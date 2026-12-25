import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { slug as githubSlug } from "github-slugger";
import matter from "gray-matter";

export const POSTS_COLLECTION_ROOT = "src/content/posts";

// 与 src/utils/schema-image.ts 的 import.meta.glob 保持一致，这些图片由 Astro/Vite 处理
const ASTRO_PROCESSED_EXTENSIONS = new Set([
	".md",
	".mdx",
	".markdown",
	".png",
	".jpg",
	".jpeg",
	".webp",
	".avif",
	".gif",
	".svg",
]);

const ENTRY_FILE_NAMES = new Set(["index.md", "index.mdx"]);

export type PostDirectory = {
	/** Astro 内容条目的 id，同时也是文章路由 /posts/<id>/ 中的 id */
	id: string;
	/** 文章源码目录的绝对路径 */
	directory: string;
	/** 文章入口 Markdown 文件的绝对路径 */
	entryFile: string;
	draft: boolean;
};

/**
 * 判断文件是否由 Astro 内容集合或图片管线处理。
 * 处理过的文件不需要在文章输出目录里额外复制一份。
 */
export function isAstroProcessedFile(filePath: string): boolean {
	return ASTRO_PROCESSED_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

/**
 * 判断文章目录中的文件是否需要原样复制到输出目录。
 * 隐藏文件（如 .DS_Store）不复制。
 */
export function isCopyablePostAsset(filePath: string): boolean {
	const basename = path.basename(filePath);
	if (basename.startsWith(".")) return false;
	return !isAstroProcessedFile(filePath);
}

/**
 * 按 Astro glob loader 的默认 generateId 规则计算文章条目 id：
 * - frontmatter 有 slug 时优先使用 slug；
 * - 否则对相对路径逐段 slugify，并去掉末尾的 /index。
 */
export async function computePostEntryId(
	entryFile: string,
	postsRoot: string,
): Promise<{ id: string; draft: boolean } | null> {
	let frontmatter: Record<string, unknown>;
	try {
		const contents = await fs.readFile(entryFile, "utf-8");
		frontmatter = matter(contents).data as Record<string, unknown>;
	} catch {
		return null;
	}

	const draft = frontmatter.draft === true;

	if (frontmatter.slug) {
		return { id: String(frontmatter.slug), draft };
	}

	const relativePath = path
		.relative(postsRoot, entryFile)
		.split(path.sep)
		.join("/");
	const withoutExt = relativePath.replace(/\.[^./]+$/, "");
	const id = withoutExt
		.split("/")
		.map((segment) => githubSlug(segment))
		.join("/")
		.replace(/\/index$/, "");

	if (!id) return null;
	return { id, draft };
}

/**
 * 判断目录是否直接包含文章入口文件（index.md / index.mdx）。
 */
async function hasPostEntryFile(directory: string): Promise<boolean> {
	try {
		const entries = await fs.readdir(directory, { withFileTypes: true });
		return entries.some(
			(entry) => entry.isFile() && ENTRY_FILE_NAMES.has(entry.name),
		);
	} catch {
		return false;
	}
}

/**
 * 递归列出文章目录中需要原样复制的文件，跳过隐藏目录、隐藏文件，
 * 以及嵌套的其他文章目录（其附件由对应文章自己负责）。
 */
export async function listCopyablePostAssets(
	directory: string,
): Promise<string[]> {
	let entries: Dirent[];
	try {
		entries = await fs.readdir(directory, { withFileTypes: true });
	} catch {
		return [];
	}

	const files = await Promise.all(
		entries.map(async (entry) => {
			const fullPath = path.join(directory, entry.name);
			if (entry.isDirectory()) {
				if (entry.name.startsWith(".")) return [];
				if (await hasPostEntryFile(fullPath)) return [];
				return listCopyablePostAssets(fullPath);
			}
			if (!entry.isFile()) return [];
			return isCopyablePostAsset(fullPath) ? [fullPath] : [];
		}),
	);

	return files.flat();
}

/**
 * 计算文章附件在输出目录中的目标路径：
 * `<outputRoot>/posts/<文章 id>/<文章目录内相对路径>`。
 */
export function getPostAssetOutputPath(
	outputRoot: string,
	post: PostDirectory,
	sourceFile: string,
): string {
	const relativePath = path.relative(post.directory, sourceFile);
	return path.join(outputRoot, "posts", ...post.id.split("/"), relativePath);
}

/**
 * 列出构建输出中由 post-assets 集成复制的附件路径（跳过 draft 文章），
 * 供构建后脚本识别并跳过这些原样复制的附件。
 */
export async function getCopiedPostAssetPaths(
	outputRoot: string,
	postsRoot: string = path.join(process.cwd(), POSTS_COLLECTION_ROOT),
): Promise<string[]> {
	const posts = await scanPostDirectories(postsRoot);
	const paths: string[] = [];
	for (const post of posts) {
		// 生产构建不会生成 draft 文章页面，也没有复制其附件
		if (post.draft) continue;
		const files = await listCopyablePostAssets(post.directory);
		for (const file of files) {
			paths.push(getPostAssetOutputPath(outputRoot, post, file));
		}
	}
	return paths;
}

/**
 * 递归扫描文章目录（包含 index.md / index.mdx 的目录），
 * 返回每篇文章的 id、源码目录以及是否 draft。
 */
export async function scanPostDirectories(
	postsRoot: string = path.join(process.cwd(), POSTS_COLLECTION_ROOT),
): Promise<PostDirectory[]> {
	const posts: PostDirectory[] = [];

	async function walk(directory: string): Promise<void> {
		let entries: Dirent[];
		try {
			entries = await fs.readdir(directory, { withFileTypes: true });
		} catch {
			return;
		}

		const entryFile = entries.find(
			(entry) => entry.isFile() && ENTRY_FILE_NAMES.has(entry.name),
		);

		if (entryFile) {
			const entryPath = path.join(directory, entryFile.name);
			const info = await computePostEntryId(entryPath, postsRoot);
			if (info) {
				posts.push({
					id: info.id,
					directory,
					entryFile: entryPath,
					draft: info.draft,
				});
			}
		}

		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			if (entry.name.startsWith(".")) continue;
			await walk(path.join(directory, entry.name));
		}
	}

	await walk(postsRoot);
	return posts;
}

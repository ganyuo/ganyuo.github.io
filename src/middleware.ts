import { defineMiddleware } from "astro:middleware";
import fs from "node:fs/promises";
import path from "node:path";
import {
	DYNAMIC_COLLECTION_ROOT,
	DYNAMIC_IMAGE_URL_PREFIX,
} from "@/utils/dynamic-images";
import { isCopyablePostAsset, scanPostDirectories } from "@/utils/post-assets";

const mimeTypes: Record<string, string> = {
	".avif": "image/avif",
	".webp": "image/webp",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".svg": "image/svg+xml",
	".html": "text/html; charset=utf-8",
	".htm": "text/html; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".pdf": "application/pdf",
	".txt": "text/plain; charset=utf-8",
	".md": "text/markdown; charset=utf-8",
	".csv": "text/csv; charset=utf-8",
	".xml": "application/xml; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".zip": "application/zip",
	".gz": "application/gzip",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
	".ogg": "audio/ogg",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".otf": "font/otf",
	".wasm": "application/wasm",
};

// 开发模式下缓存文章 id -> 源码目录映射，短 TTL 让新增文章无需重启即可生效
let postDirectoriesCache: {
	map: Map<string, string>;
	expiresAt: number;
} | null = null;

async function getPostAssetDirectories(): Promise<Map<string, string>> {
	if (postDirectoriesCache && postDirectoriesCache.expiresAt > Date.now()) {
		return postDirectoriesCache.map;
	}
	const posts = await scanPostDirectories();
	const map = new Map(posts.map((post) => [post.id, post.directory]));
	postDirectoriesCache = { map, expiresAt: Date.now() + 1000 };
	return map;
}

/**
 * 开发模式下解析 `/posts/<文章 id>/<附件相对路径>` 对应的源码文件。
 * 只解析文章目录内 Astro 不处理的文件，并阻止越出文章目录。
 */
async function resolvePostAssetPath(pathname: string): Promise<string | null> {
	const prefix = "/posts/";
	if (!pathname.startsWith(prefix)) return null;

	let decodedPath: string;
	try {
		decodedPath = decodeURIComponent(pathname.slice(prefix.length));
	} catch {
		return null;
	}
	if (!decodedPath || decodedPath.endsWith("/")) return null;

	const directories = await getPostAssetDirectories();
	const ids = [...directories.keys()].sort((a, b) => b.length - a.length);
	for (const id of ids) {
		const idPrefix = `${id}/`;
		if (!decodedPath.startsWith(idPrefix)) continue;

		const relativePath = decodedPath.slice(idPrefix.length);
		if (!relativePath) continue;

		const directory = directories.get(id);
		if (!directory) continue;

		const filePath = path.resolve(directory, relativePath);
		const directoryWithSep = `${path.resolve(directory)}${path.sep}`;
		if (!filePath.startsWith(directoryWithSep)) return null;
		if (!isCopyablePostAsset(filePath)) return null;
		return filePath;
	}

	return null;
}

/**
 * 开发模式下为文章相对引用的附件提供访问：
 * `/posts/<文章 id>/<相对路径>` 映射到 `src/content/posts` 对应文章目录。
 * 构建产物中附件已由 post-assets 集成复制到 `dist`，无需此中间件。
 */
export const onRequest: ReturnType<typeof defineMiddleware> = defineMiddleware(
	async (context, next) => {
		if (!import.meta.env.DEV) return next();
		const url = new URL(context.request.url);

		if (url.pathname.startsWith(`${DYNAMIC_IMAGE_URL_PREFIX}/`)) {
			const relativePath = decodeURI(
				url.pathname.slice(DYNAMIC_IMAGE_URL_PREFIX.length + 1),
			);
			const filePath = path.join(
				process.cwd(),
				DYNAMIC_COLLECTION_ROOT,
				relativePath,
			);
			try {
				const data = await fs.readFile(filePath);
				return new Response(data, {
					headers: {
						"Content-Type":
							mimeTypes[path.extname(filePath).toLowerCase()] ||
							"application/octet-stream",
					},
				});
			} catch {
				return next();
			}
		}

		const postFilePath = await resolvePostAssetPath(url.pathname);
		if (postFilePath) {
			try {
				const data = await fs.readFile(postFilePath);
				return new Response(data, {
					headers: {
						"Content-Type":
							mimeTypes[path.extname(postFilePath).toLowerCase()] ||
							"application/octet-stream",
					},
				});
			} catch {
				return next();
			}
		}

		return next();
	},
);

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";
import {
	getPostAssetOutputPath,
	listCopyablePostAssets,
	POSTS_COLLECTION_ROOT,
	scanPostDirectories,
} from "../utils/post-assets";

/**
 * 把文章目录中 Astro 不处理的文件（PDF、独立 HTML、JSON 等）原样复制到
 * `dist/posts/<文章 id>/<文章目录内相对路径>`；Markdown 和图片保持 Astro 原有处理。
 */
export function postAssets(): AstroIntegration {
	return {
		name: "post-assets",
		hooks: {
			async "astro:build:done"({ dir, logger }) {
				const postsRoot = path.join(process.cwd(), POSTS_COLLECTION_ROOT);
				const outputRoot = fileURLToPath(dir);
				const posts = await scanPostDirectories(postsRoot);

				let copied = 0;
				for (const post of posts) {
					// 生产构建不会生成 draft 文章页面，避免留下孤立的附件文件
					if (post.draft) continue;

					const files = await listCopyablePostAssets(post.directory);
					for (const file of files) {
						const target = getPostAssetOutputPath(outputRoot, post, file);
						await fs.mkdir(path.dirname(target), { recursive: true });
						await fs.copyFile(file, target);
						copied++;
					}
				}

				if (copied > 0) {
					logger.info(`Copied ${copied} unprocessed post asset file(s).`);
				}
			},
		},
	};
}

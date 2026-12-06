import { mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";

/**
 * 统计 DATA_ROOT 下实际文件字节数。
 * 不跟随符号链接，避免把卷外文件计入或读入。
 */
export async function getDataUsageBytes(root = config.dataRoot) {
  let total = 0;

  async function walk(directory) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }

    for (const entry of entries) {
      const target = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await walk(target);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const info = await stat(target);
        total += Number(info.size) || 0;
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
  }

  await walk(root);
  return total;
}

export async function getStorageSummary() {
  const usedBytes = await getDataUsageBytes();
  return {
    usedBytes,
    quotaBytes: config.dataQuotaBytes,
    availableBytes: Math.max(0, config.dataQuotaBytes - usedBytes)
  };
}

export async function ensureDataRoot() {
  await mkdir(config.dataRoot, { recursive: true });
}

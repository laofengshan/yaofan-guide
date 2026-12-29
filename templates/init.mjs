#!/usr/bin/env node
// 首次初始化：从示例文件生成自己的 config.json 和 data.json（已存在则不覆盖）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const demo = process.argv.includes("--demo");

function copyIfMissing(src, dest) {
  if (fs.existsSync(dest)) {
    console.log(`已存在，跳过：${path.basename(dest)}`);
    return;
  }
  fs.copyFileSync(src, dest);
  console.log(`已创建：${path.basename(dest)}`);
}

copyIfMissing(path.join(__dirname, "config.example.json"), path.join(__dirname, "config.json"));

const dataPath = path.join(__dirname, "data.json");
if (fs.existsSync(dataPath)) {
  console.log("已存在，跳过：data.json");
} else if (demo) {
  fs.copyFileSync(path.join(__dirname, "data.example.json"), dataPath);
  console.log("已创建：data.json（含 3 条虚构示例岗位，正式使用前请清空 jobs）");
} else {
  const empty = JSON.parse(fs.readFileSync(path.join(__dirname, "data.example.json"), "utf8"));
  empty.jobs = [];
  empty.meta.isExample = false;
  fs.writeFileSync(dataPath, JSON.stringify(empty, null, 2), "utf8");
  console.log("已创建：data.json（空台账）");
}

fs.mkdirSync(path.join(__dirname, "resumes"), { recursive: true });
console.log("初始化完成。下一步：编辑 config.json 填写昵称、简历版本和求职偏好，然后运行 node server.mjs");

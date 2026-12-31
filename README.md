# china-cdt-exam

用于 CDT 考试页面的油猴（Tampermonkey / Violentmonkey）辅助脚本：自动拦截 `startExam` 接口响应（新版 MD5 答案格式），在答题页高亮正确选项并在悬浮面板显示答案与解析。

## 文件说明

- [cdt_exam_helper.user.js](cdt_exam_helper.user.js) — 油猴脚本主体
- `单选题.txt` / `判断题.txt` — 页面 DOM 结构参考夹具

## 使用方式

1. 安装浏览器扩展 [Tampermonkey](https://www.tampermonkey.net/) 或 Violentmonkey。
2. 新建脚本并粘贴 [cdt_exam_helper.user.js](cdt_exam_helper.user.js) 保存。
3. 打开考试页面点击「开始考试」，脚本会自动捕获题库并在页面高亮正确选项。
4. 若未自动拦截到接口，可在 F12 控制台复制 `startExam` 响应 JSON 后执行 `cdtLoad(json)` 手动载入。

## 特性

- 纯原生 JS 实现（内置 RFC 1321 MD5），零外部依赖
- 兼容单选、多选、判断题，页面题序与选项重排不影响匹配
- 题干撞车与重复题安全消歧，支持同题重复选项文字兜底定位
- Shadow DOM 悬浮面板，支持拖拽、开关高亮、重新扫描与题库关键词搜索

## 许可证

本项目基于 [MIT License](LICENSE) 开源。

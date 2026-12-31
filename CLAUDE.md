# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

围绕某考试系统 `startExam` 接口返回值，提供油猴脚本 [cdt_exam_helper.user.js](cdt_exam_helper.user.js)，在考试页面上拦截响应并直接高亮正确选项。

仓库内参考夹具：
- `单选题.txt` / `判断题.txt` — 考试页 DOM 片段，用作油猴脚本的结构参考和测试夹具

无构建流程，直接编辑 [cdt_exam_helper.user.js](cdt_exam_helper.user.js) 后粘贴/更新到油猴扩展即可，可用 `node` 跑脚本逻辑验证。

## startExam 接口数据结构（理解代码的关键）

真正的载荷在 `data` 字段下（顶层还有 `flag`/`msg`/`code`/`attribute`）。`data` 里题目数组：

- `questions` — 若非空则优先使用；否则合并 `singleQuestions`、`multiQuestions`、`judgeQuestions`
- `singleQuestions` — 单选题，`quesType == "0"`
- `multiQuestions` — 多选题，`quesType == "1"`
- `judgeQuestions` — 判断题，`quesType == "2"`

不同题型的 `answer` 字段均为新版 **MD5 格式**：

- 单选/多选：`answer` 是正确选项 `id` 的 MD5（多选兼容逗号分隔的多个 MD5 或逗号拼接 id 串整体求 MD5），在 `answerList` 中按 `md5(o.id)` 反查对应选项内容。
- 判断题：没有 `answerList`（为 `null`），`answer` 为 `md5("1")`（正确：`c4ca4238a0b923820dcc509a6f75849b`）或 `md5("0")`（错误：`cfcd208495d565ef66e7dff9f98764da`）。

## 油猴脚本的关键约束

改 [cdt_exam_helper.user.js](cdt_exam_helper.user.js) 时注意以下几点：

1. **优先按选项内容文字匹配、按页面实际字母展示。** 页面可能重排选项，因此正常情况下不能用 JSON 的 `answerNumber` 去定位或展示。仅当**同一题内出现重复选项文字**（如两个选项文字均为 `PDCA`）导致文字匹配多命中，且校验页面所有选项的字母与文字顺序与 JSON 逐项一致时，才按 `answerNumber` 兜底唯一定位。
2. **题干撞车与重复题消歧。** 题库中可能存在互为子串的撞车题（如 `...不得小于(   )。` → `8m` 与 `...不得小于(   )m。` → `8`），也可能抽到完全重复的题。`matchBank()` 消歧顺序为：精确匹配 → 选项集合比对 → 选项顺序比对 → 题干长度最接近 → 若仍并列，仅当所有候选的 `answerSig`（题型 + 严格归一化答案签名）完全一致时返回，否则返回 `null`。**标错答案比不标更糟，宁可放弃。**
3. **页面 DOM 结构**：`h2` 题干 + `ul > li > span(字母，新版判断题可无) + p(内容)`，详见脚本头部注释。

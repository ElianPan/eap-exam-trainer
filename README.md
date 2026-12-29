# EAP Exam Trainer · 学术英语全卷刷题、模考与直接开背框架

一个轻量、零重型前端框架依赖、面向移动端（iPhone Safari / 手机浏览器）与桌面端优化的 **学术英语（English for Academic Purposes）客观单选训练、70 分限时模考与全卷 100% 直接开背清单 Web 应用**。

> **题库与版权说明**：本仓库自带一份 **55 题原创理工学术英语示例题库**（`src/data/objective_bank.json`）与 **69 条原创全卷示例背诵清单**（`src/data/memorization_list.json`），开箱即可完整体验刷题、70 分限时模考与背诵打卡。你可以按下方 JSON Schema 替换为自己的课程内容，但请勿将受版权保护的教材原题或内部考题公开发布到公开仓库。

---

## 核心功能 Features

- **四大客观题专项刷题（70%）**
  - **Part I · 英英释义配对（15%）**：自动抽取干扰项、支持按 Unit 筛选与随机重排。
  - **Part II · 非同义词辨析（10%）**：四选一找出非同义词，附清晰词义辨析。
  - **Part III · 学术单句填空与搭配（15%）**：支持语境线索开关（Hint）与中文解析。
  - **Part IV · 学术阅读理解（30%）**：支持「定位证据段」高亮、手机端原文折叠，以及**逐段中文翻译开关（显示/隐藏原文翻译）**。
- **全真 70 分限时模考（65 分钟 · 55 题）**
  - 按 `Part I (15×1) + Part II (10×1) + Part III (15×1) + Part IV (15×2)` 实时随机组卷。
  - 答题期间严格隐藏译文与解析；支持题号导航卡、待查旗标（⚑）、暂停计时；交卷后自动评分、展开题干翻译与阅读逐段译文开关。
- **全卷 100%「直接开背」清单（Part I–VI 全覆盖）**
  - 完整覆盖客观题高频词表、学术搭配红黑榜、**Part V Paraphrase 改写招式与对照**、**Part VI Summary 100–150 词单段模板与范文**，以及考场 IMRD 阅读定位法。
  - **双模式 + 单手手势**：支持「清单浏览（遮挡自测 + 原地无跳动打卡 + 全局检索 + 子分组切片）」与 **「⚡ 闪卡专注模式（支持右滑已背会 / 左滑短期回炉、15 张微冲刺、正反双向互换与 🧘 沉浸全屏）」**。
  - **考前星标 & 磨耳朵连播**：任意卡片支持「⭐ 重点星标」收入考前急救夹；内置浏览器原生英语朗读（`🔊` / 🎧 自动连播 + `0.75× / 0.95× / 1.15×` 调速，离线可用），自动高亮 `[线索词]`、`❌`、`✅`，并记住上次背诵进度与偏好。
- **答题后自动展示题干中文翻译**
  - 专项刷题、模考交卷复盘与错题本中，选定答案后自动显示英文题干对应的中文翻译。
- **错题急救本 & 70 分折算预测**
  - 自动收录错题并在「错题重刷」中答对一次自动移出；按四大题型权重动态折算 70 分客观题预测成绩。
- **开箱本地模式 + 可选 Firebase 云同步**
  - 未配置 Firebase 时自动启用浏览器 `localStorage` 本地离线持久化，零配置即可运行。
  - 配置自己的 `firebase-applet-config.json` 后无缝解锁 Google 登录、Firestore 实时跨设备同步，并附带严格权限校验的 [`firestore.rules`](./firestore.rules)。
- **体验细节**
  - 深色 / 浅色主题一键切换；桌面端支持刷题快捷键（`1-4`/`A-D`、`Enter`/`→`）及闪卡快捷键（`Space` 翻面、`←`/`1` 回炉、`→`/`2`/`Enter` 已背会、`R` 朗读、`S` 星标、`Esc` 退出沉浸）。

---

## 快速开始 Quick Start

无需任何云端配置，克隆即可本地运行：

```bash
git clone https://github.com/ElianPan/eap-exam-trainer.git
cd eap-exam-trainer
npm install
npm run dev
```

打开终端输出的地址（默认 `http://localhost:5173`）即可开始刷题、模考与背诵。

构建生产包并通过内置 Express 服务器启动：

```bash
npm run build
npm start
# 默认监听 http://localhost:8080，提供 /healthz 健康检查接口
```

---

## 自定义题库与背诵清单 Custom Data Schemas

### 1. 客观刷题题库 [`src/data/objective_bank.json`](./src/data/objective_bank.json)

替换后界面上的题量统计、单元筛选下拉框与模考分区都会自动适配：

```json
{
  "part1": [
    {
      "id": "p1_1",
      "unit": 1,
      "group": "Research Methods",
      "def": "English definition...",
      "answer": "empirical",
      "zh": "中文释义",
      "promptZh": "英文释义的中文翻译（可选）"
    }
  ],
  "part2": [
    {
      "id": "p2_odd_1",
      "source": "Odd-One-Out · Verbs",
      "unit": 1,
      "options": ["reduce", "diminish", "curtail", "amplify"],
      "answer": "amplify",
      "syns": ["reduce", "diminish", "curtail"],
      "explain": "解析说明"
    }
  ],
  "part3": [
    {
      "id": "p3_1",
      "source": "U1 · Research Methods",
      "sentence": "Sentence with ________ blank.",
      "clue": "可选语境提示",
      "options": ["optA", "optB", "optC", "optD"],
      "answer": "optA",
      "explain": "解析说明",
      "promptZh": "句子的中文翻译（可选）"
    }
  ],
  "part4": [
    {
      "id": "r1",
      "title": "Passage 1: Title",
      "paragraphs": ["[1] Paragraph 1...", "[2] Paragraph 2..."],
      "paragraphsZh": ["[1] 第一段中文译文...", "[2] 第二段中文译文..."],
      "questions": [
        {
          "id": "r1_q1",
          "type": "Detail",
          "evidence_para": 0,
          "prompt": "Question text?",
          "promptZh": "题干中文翻译（可选）",
          "options": ["A", "B", "C", "D"],
          "answer": "A",
          "explain": "解析说明"
        }
      ]
    }
  ]
}
```

### 2. 直接开背清单 [`src/data/memorization_list.json`](./src/data/memorization_list.json)

采用「`sections` → `groups` → `items`」三层结构，支持任意增减背诵板块（模板、词汇、改写、搭配等）：

```json
{
  "title": "全卷 100% 考前直接开背清单",
  "subtitle": "副标题说明",
  "sections": [
    {
      "id": "part6",
      "shortLabel": "VI Summary",
      "title": "一、Part VI Summary 模板",
      "badge": "15% 主观",
      "tip": "板块顶部的复习提醒（可选）",
      "groups": [
        {
          "id": "g_p6_tpl",
          "title": "1.1 万能单段骨架",
          "items": [
            {
              "id": "m_p6_tpl_a",
              "tag": "模板 A",
              "front": "正面提示 / 原句 / 普通词（遮挡模式下保持可见）",
              "back": "背面答案 / 模板正文 / 改写句（遮挡模式下点击翻开）",
              "note": "补充解析或记忆技巧（可选）",
              "mono": true,
              "jumpTo": "可选：目标 section id，用于目录卡片直达跳转"
            }
          ]
        }
      ]
    }
  ]
}
```

---

## 可选：开启 Firebase 跨设备云同步

如果需要手机与电脑跨设备同步错题本和模考记录：

1. 在 [Firebase Console](https://console.firebase.google.com/) 创建项目，启用 **Google Authentication** 与 **Cloud Firestore**。
2. 复制配置模板并填入你自己的 Firebase Web App 配置（该文件已在 `.gitignore` 中，不会被提交到 Git）：

   ```bash
   cp firebase-applet-config.example.json firebase-applet-config.json
   cp .firebaserc.example .firebaserc
   ```

3. 部署仓库自带的最小权限安全规则 [`firestore.rules`](./firestore.rules)（数据模型说明见 [`firebase-blueprint.json`](./firebase-blueprint.json)）：

   ```bash
   firebase deploy --only firestore:rules
   ```

4. 在 Firebase Authentication 的 **Authorized domains** 中加入你的部署域名。

---

## 目录结构 Project Structure

```text
eap-exam-trainer/
├── index.html                           # 入口页面（含 iOS Safari viewport/Web App 优化）
├── server.js                            # Express 生产静态服务 + /healthz
├── package.json                         # Vite + Express + Firebase SDK
├── firestore.rules                      # 严格按 ownerId 隔离与字段校验的 Firestore 规则
├── firebase-blueprint.json              # Firestore 集合 Schema 说明
├── firebase-applet-config.example.json  # Firebase Web 配置模板
├── .firebaserc.example                  # Firebase CLI 项目配置模板
└── src/
    ├── main.js                          # 专项刷题 / 限时模考 / 直接开背 / 错题本 / 统计核心逻辑
    ├── styles.css                       # 响应式移动端优先样式与深浅色主题
    ├── firebase.js                      # 可选云端认证与同步封装（无配置时自动降级本地）
    └── data/
        ├── objective_bank.json          # 55 题原创理工学术英语示例题库
        └── memorization_list.json       # 69 条原创全卷直接开背示例清单
```

---

## License

[MIT](./LICENSE) © 2026 ElianPan

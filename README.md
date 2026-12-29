# EAP Exam Trainer · 学术英语客观单选刷题与模考框架

一个轻量、零重型前端框架依赖、面向移动端（iPhone Safari / 手机浏览器）与桌面端优化的 **学术英语（English for Academic Purposes）客观单选题型训练与全真 70 分限时模考 Web 应用**。

> **题库与版权说明**：本仓库自带一份 **55 题 100% 原创理工学术英语示例题库**（`src/data/objective_bank.json`，涵盖 4 大题型与 3 篇原创短文），开箱即可体验完整刷题与 70 分限时模考流程。你可以按下方 JSON Schema 替换为自己的课程题库，但请勿将受版权保护的教材原题或内部考题公开发布到公开仓库。

---

## 核心功能 Features

- **四大客观题专项刷题**
  - **Part I · 英英释义配对（15%）**：自动抽取干扰项、支持按 Unit 筛选与随机重排。
  - **Part II · 非同义词辨析（10%）**：四选一找出非同义词，附清晰词义辨析。
  - **Part III · 学术单句填空与搭配（15%）**：支持语境线索开关（Hint）与中文解析。
  - **Part IV · 学术阅读理解（30%）**：支持「定位证据段」高亮、手机端原文折叠，以及**逐段中文翻译开关（显示/隐藏原文翻译）**。
- **全真 70 分限时模考（65 分钟 · 55 题）**
  - 按 `Part I (15×1) + Part II (10×1) + Part III (15×1) + Part IV (15×2)` 实时随机组卷。
  - 答题期间严格隐藏译文与解析；支持题号导航卡、待查旗标（⚑）、暂停计时；交卷后自动评分、展开题干翻译与阅读逐段译文开关。
- **答题后自动展示题干中文翻译**
  - 专项刷题、模考交卷复盘与错题本中，选定答案后自动显示英文题干对应的中文翻译。
- **错题急救本 & 70 分折算预测**
  - 自动收录错题并在「错题重刷」中答对一次自动移出；按四大题型权重动态折算 70 分客观题预测成绩。
- **开箱本地模式 + 可选 Firebase 云同步**
  - 未配置 Firebase 时自动启用浏览器 `localStorage` 本地离线持久化，零配置即可运行。
  - 配置自己的 `firebase-applet-config.json` 后无缝解锁 Google 登录、Firestore 实时跨设备同步，并附带经过严格权限校验的 [`firestore.rules`](./firestore.rules)。
- **体验细节**
  - 深色 / 浅色主题一键切换；桌面端支持键盘快捷键（`1-4` / `A-D` 选择，`Enter` / `→` 下一题）。

---

## 快速开始 Quick Start

无需任何云端配置，克隆即可本地运行：

```bash
git clone https://github.com/ElianPan/eap-exam-trainer.git
cd eap-exam-trainer
npm install
npm run dev
```

打开终端输出的地址（默认 `http://localhost:5173`）即可开始刷题与模考。

构建生产包并通过内置 Express 服务器启动：

```bash
npm run build
npm start
# 默认监听 http://localhost:8080，提供 /healthz 健康检查接口
```

---

## 自定义题库 Question Bank Schema

只需替换 [`src/data/objective_bank.json`](./src/data/objective_bank.json)，界面上的题量统计、单元筛选下拉框与模考分区都会自动适配。数据结构如下：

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
    ├── main.js                          # 专项刷题 / 限时模考 / 错题本 / 统计核心逻辑
    ├── styles.css                       # 响应式移动端优先样式与深浅色主题
    ├── firebase.js                      # 可选云端认证与同步封装（无配置时自动降级本地）
    └── data/
        └── objective_bank.json          # 55 题原创理工学术英语示例题库
```

---

## License

[MIT](./LICENSE) © 2026 ElianPan

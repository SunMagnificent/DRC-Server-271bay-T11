const fs = require('fs');
const path = require('path');

const QUESTION_FILE = path.join(__dirname, '..', 'data', 'playground', 'tang-wang-questions.json');

const DEFAULT_QUESTIONS = [
    { id: 'tw-001', prompt: '如果唐度是一种气势，你会先用它做什么？', options: [{ text: '稳住阵脚', tangDu: 60 }, { text: '直接压制', tangDu: 90 }, { text: '观察对手', tangDu: 45 }, { text: '随机应变', tangDu: 75 }] },
    { id: 'tw-002', prompt: '对手连续答对时，你会怎么调整？', options: [{ text: '加快节奏', tangDu: 80 }, { text: '保持节奏', tangDu: 65 }, { text: '换个思路', tangDu: 75 }, { text: '先看清题目', tangDu: 55 }] },
    { id: 'tw-003', prompt: '哪一种称号最符合你的唐王风格？', options: [{ text: '谋定后动', tangDu: 70 }, { text: '一骑当先', tangDu: 95 }, { text: '厚积薄发', tangDu: 78 }, { text: '四两拨千斤', tangDu: 82 }] },
    { id: 'tw-004', prompt: '遇到不确定的选项，你更看重什么？', options: [{ text: '第一直觉', tangDu: 72 }, { text: '题干细节', tangDu: 88 }, { text: '风险控制', tangDu: 63 }, { text: '对手反应', tangDu: 76 }] },
    { id: 'tw-005', prompt: '一局比赛的最后十秒，你会选择？', options: [{ text: '稳稳收官', tangDu: 68 }, { text: '冲刺翻盘', tangDu: 98 }, { text: '干扰节奏', tangDu: 86 }, { text: '留出余地', tangDu: 58 }] },
    { id: 'tw-006', prompt: '你认为最强的队伍应该具备什么？', options: [{ text: '速度', tangDu: 84 }, { text: '判断', tangDu: 90 }, { text: '配合', tangDu: 92 }, { text: '韧性', tangDu: 87 }] },
    { id: 'tw-007', prompt: '如果唐度可以兑换奖励，你会优先兑换？', options: [{ text: '专属称号', tangDu: 66 }, { text: '赛季徽章', tangDu: 74 }, { text: '排行榜加成', tangDu: 91 }, { text: '隐藏题目', tangDu: 83 }] },
    { id: 'tw-008', prompt: '比赛开始前，你最想对对手说什么？', options: [{ text: '请多指教', tangDu: 62 }, { text: '放马过来', tangDu: 94 }, { text: '享受比赛', tangDu: 80 }, { text: '稳住别浪', tangDu: 71 }] },
    { id: 'tw-009', prompt: '当两人的分数非常接近时，胜负取决于？', options: [{ text: '临场发挥', tangDu: 89 }, { text: '答题速度', tangDu: 93 }, { text: '稳定心态', tangDu: 85 }, { text: '最后选择', tangDu: 97 }] },
    { id: 'tw-010', prompt: '你会怎样庆祝赢下唐王争霸赛？', options: [{ text: '截图留念', tangDu: 57 }, { text: '挑战下一局', tangDu: 88 }, { text: '邀请好友', tangDu: 79 }, { text: '低调收下', tangDu: 64 }] }
];

function clampInt(value, min, max, fallback) {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

function normalizeQuestion(raw, index) {
    if (!raw || typeof raw !== 'object') throw new Error(`第 ${index + 1} 题格式无效`);
    const prompt = String(raw.prompt || raw.question || '').trim();
    if (!prompt || prompt.length > 500) throw new Error(`第 ${index + 1} 题题干为空或过长`);
    if (!Array.isArray(raw.options) || raw.options.length < 2 || raw.options.length > 6) {
        throw new Error(`第 ${index + 1} 题选项数量必须为 2-6 个`);
    }
    const options = raw.options.map((option, optionIndex) => {
        const text = typeof option === 'string' ? option.trim() : String(option && (option.text || option.label) || '').trim();
        const tangDu = clampInt(typeof option === 'object' ? option.tangDu : 0, 0, 100, 0);
        if (!text || text.length > 200) throw new Error(`第 ${index + 1} 题第 ${optionIndex + 1} 个选项无效`);
        return { text, tangDu };
    });
    const id = String(raw.id || `tw-${String(index + 1).padStart(3, '0')}`).trim().slice(0, 80);
    return { id: id || `tw-${index + 1}`, prompt, options };
}

function ensureQuestionFile() {
    fs.mkdirSync(path.dirname(QUESTION_FILE), { recursive: true });
    if (!fs.existsSync(QUESTION_FILE)) {
        fs.writeFileSync(QUESTION_FILE, JSON.stringify(DEFAULT_QUESTIONS, null, 2), 'utf8');
    }
}

function loadQuestions() {
    ensureQuestionFile();
    try {
        const raw = JSON.parse(fs.readFileSync(QUESTION_FILE, 'utf8'));
        if (!Array.isArray(raw)) throw new Error('题库必须是数组');
        return raw.map(normalizeQuestion);
    } catch (error) {
        console.error('游乐场题库读取失败，使用内置题库:', error.message);
        return DEFAULT_QUESTIONS.map(normalizeQuestion);
    }
}

function saveQuestions(raw) {
    if (!Array.isArray(raw)) throw new Error('题库必须是 JSON 数组');
    if (raw.length < 1 || raw.length > 5000) throw new Error('题库数量必须为 1-5000 题');
    const questions = raw.map(normalizeQuestion);
    ensureQuestionFile();
    fs.writeFileSync(QUESTION_FILE, JSON.stringify(questions, null, 2), 'utf8');
    return questions;
}

function sampleQuestions(requestedCount) {
    const questions = loadQuestions().slice();
    const count = clampInt(requestedCount, 0, 50, 10) || 10;
    for (let i = questions.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        const temp = questions[i];
        questions[i] = questions[j];
        questions[j] = temp;
    }
    return questions.slice(0, Math.min(count, questions.length));
}

module.exports = { QUESTION_FILE, DEFAULT_QUESTIONS, loadQuestions, saveQuestions, sampleQuestions };

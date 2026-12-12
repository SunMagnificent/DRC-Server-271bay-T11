/** Tailwind 配置 —— 用于离线预编译 public/static/tailwind.css
 *  重新生成：npm run build:css
 */
module.exports = {
  content: ['./views/**/*.ejs'],
  safelist: [
    // 带透明度斜杠的类，content 扫描对 EJS 不敏感，显式列出
    'bg-black/40', 'bg-black/50', 'bg-black/60',
    'bg-slate-50/50', 'bg-slate-50/60', 'bg-slate-900/40',
    // 常用 hover/状态色（由 EJS 三元表达式动态拼接）
    { pattern: /^(bg|text|border)-(rose|emerald|amber|indigo|slate|violet|sky|teal)-(50|100|200|300|400|500|600|700|800|900)$/ },
    'hover:text-red-600','hover:bg-slate-50/50','hover:text-emerald-800','hover:text-rose-800',
    'hover:text-indigo-800','hover:text-indigo-600','hover:bg-indigo-700','hover:bg-indigo-100',
    'hover:bg-emerald-100','hover:bg-rose-100','hover:bg-violet-100','hover:bg-amber-100',
    'hover:bg-slate-50','hover:text-rose-600','hover:shadow-md',
    { pattern: /^(min-w|max-w|w|h)-(1|2|3|4|5|6|8|10|12|16|20|24|32|40|48|56|64)$/ },
    'aspect-[3/4]',
    'space-x-1', 'space-y-1', 'space-y-1.5', 'space-y-2', 'space-y-3', 'space-y-4', 'space-y-5',
    'mb-0.5', 'mb-1', 'mb-1.5', 'mb-2', 'mb-3', 'mb-4', 'gap-1', 'gap-1.5', 'gap-2', 'gap-3',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', '"PingFang SC"', '"Microsoft YaHei"', 'sans-serif'],
      },
    },
  },
};

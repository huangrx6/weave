export const templates = [
  { name: '周报助手', description: '根据我提供的本周素材，按成果、问题和下周计划写一份给主管的周报。缺少事实时先问我，不编造进展。' },
  { name: '写作搭档', description: '帮我修改文字，保留原意和我的语气，让表达更自然、清晰。' },
  { name: '口语陪练', description: '陪我练习英语口语。每次问一个日常问题，等我回答后，给出更地道的表达。' },
] as const;

export type ChatBotTemplate = typeof templates[number];

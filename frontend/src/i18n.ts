import { computed, ref, watch } from 'vue'
import zhCn from 'element-plus/dist/locale/zh-cn.mjs'
import en from 'element-plus/dist/locale/en.mjs'

export type Language = 'zh' | 'en'
const saved = localStorage.getItem('careercraft-language')
export const language = ref<Language>(saved === 'en' ? 'en' : 'zh')
export const elementLocale = computed(() => language.value === 'en' ? en : zhCn)
watch(language, value => {
  localStorage.setItem('careercraft-language', value)
  document.documentElement.lang = value === 'en' ? 'en' : 'zh-CN'
  document.title = value === 'en' ? 'CareerCraft · AI Career Assistant' : 'CareerCraft · AI 求职助手'
}, { immediate: true })

const labels = {
  zh: { subtitle: 'AI 求职助手', home: '首页', jobs: '职位', knowledge: '我的资料库', resumes: '简历工坊', interviews: '模拟面试', today: '今日推荐', preference: '求职偏好', profile: '我的资料', memory: 'AI 记忆', logout: '退出登录', footer: 'CareerCraft · 研究生课程项目 · 岗位信息来自公开搜索结果与用户主动收藏' },
  en: { subtitle: 'AI Career Assistant', home: 'Home', jobs: 'Jobs', knowledge: 'My Library', resumes: 'Resume Studio', interviews: 'Mock Interviews', today: "Today's Picks", preference: 'Job Preferences', profile: 'My Profile', memory: 'AI Memory', logout: 'Log Out', footer: 'CareerCraft · Graduate course project · Job listings from public search results and user saves' },
} as const
export const ui = computed(() => labels[language.value])

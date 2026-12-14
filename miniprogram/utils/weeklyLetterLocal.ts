// utils/weeklyLetterLocal.ts - 本地日记聚合本周来信与萌宠成长（后端未部署或离线时兜底）
import type { CompanionGrowth, DiaryItem, WeeklyLetter } from "./apiTypes";

function toDateKey(raw?: string): string {
  if (!raw) return "";
  const trimmed = String(raw).trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (match) {
    const [y, m, day] = match[1].split("-").map(Number);
    const check = new Date(Date.UTC(y, m - 1, day));
    return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === day ? match[1] : "";
  }
  const iso = trimmed.replace(" ", "T").replace(/(\.\d{3})\d+/, "$1");
  const d = new Date(/(Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : iso + "Z");
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function buildLocalCompanionGrowth(
  diaries: DiaryItem[],
  now: Date = new Date(),
): CompanionGrowth {
  const totalDiaries = Array.isArray(diaries) ? diaries.length : 0;
  const dateSet = new Set<string>();
  for (const item of diaries || []) {
    const key = toDateKey(item.entry_date || item.created_at);
    if (key) dateSet.add(key);
  }

  let streakDays = 0;
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!dateSet.has(formatDateKey(cursor))) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (dateSet.has(formatDateKey(cursor))) {
    streakDays += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  let stage = "初遇小狗";
  let nextMilestone = 3;
  if (totalDiaries >= 21 || streakDays >= 14) {
    stage = "灵魂画伴";
    nextMilestone = Math.max(totalDiaries + 7, 30);
  } else if (totalDiaries >= 7 || streakDays >= 7) {
    stage = "暖心挚友";
    nextMilestone = 21;
  } else if (totalDiaries >= 3 || streakDays >= 3) {
    stage = "陪伴伙伴";
    nextMilestone = 7;
  }

  const unlockedItems: string[] = [];
  if (totalDiaries >= 1) unlockedItems.push("暖茶杯");
  if (totalDiaries >= 3) unlockedItems.push("银杏书签");
  if (streakDays >= 3) unlockedItems.push("彩虹贴纸");
  if (totalDiaries >= 7) unlockedItems.push("软毛毯");
  if (streakDays >= 7) unlockedItems.push("星星徽章");

  return {
    total_diaries: totalDiaries,
    streak_days: streakDays,
    stage,
    unlocked_items: unlockedItems,
    next_milestone: nextMilestone,
  };
}

export function buildLocalWeeklyLetter(
  diaries: DiaryItem[],
  days = 7,
  now: Date = new Date(),
): WeeklyLetter {
  const safeDays = Math.max(1, Math.min(30, Number.isFinite(days) ? Math.trunc(days) : 7));
  const endDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startDate = new Date(endDate);
  startDate.setDate(startDate.getDate() - (safeDays - 1));
  const startKey = formatDateKey(startDate);
  const endKey = formatDateKey(endDate);

  const recent: DiaryItem[] = [];
  const activeDates = new Set<string>();
  const moodBreakdown: Record<string, number> = Object.create(null);

  for (const item of diaries || []) {
    const key = toDateKey(item.entry_date || item.created_at);
    if (key && key >= startKey && key <= endKey) {
      recent.push(item);
      activeDates.add(key);
      const mood = (item.mood || "平静").trim() || "平静";
      moodBreakdown[mood] = (moodBreakdown[mood] || 0) + 1;
    }
  }

  let dominantMood = "平静";
  let topCount = 0;
  for (const [mood, count] of Object.entries(moodBreakdown)) {
    if (count > topCount) {
      topCount = count;
      dominantMood = mood;
    }
  }

  const highlights = recent.slice(0, 3).map((item) => {
    const key = toDateKey(item.entry_date || item.created_at);
    const snippet = String(item.title || item.summary || item.full_content || "记录下了一个温柔的瞬间")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 36);
    return key ? `${key}：${snippet}` : snippet;
  });

  const growth = buildLocalCompanionGrowth(diaries, now);

  if (recent.length === 0) {
    return {
      period_days: safeDays,
      start_date: startKey,
      end_date: endKey,
      entry_count: 0,
      active_days: 0,
      dominant_mood: "平静",
      mood_breakdown: {},
      highlights: [],
      title: `本周 Vonnie 来信（${startDate.getMonth() + 1}月${startDate.getDate()}日-${endDate.getMonth() + 1}月${endDate.getDate()}日）`,
      letter_body:
        "这几天有点安静呢，我一直趴在书桌边等你。哪怕只有一句话、或者先点击「仅存文字」记下今天的片刻心情，我都会帮你好好收进日记本里。",
      closing_note: "什么时候想说话了，随时点开麦克风或写下来告诉我吧。",
      companion_growth: growth,
    };
  }

  return {
    period_days: safeDays,
    start_date: startKey,
    end_date: endKey,
    entry_count: recent.length,
    active_days: activeDates.size,
    dominant_mood: dominantMood,
    mood_breakdown: moodBreakdown,
    highlights,
    title: `本周 Vonnie 来信（${startDate.getMonth() + 1}月${startDate.getDate()}日-${endDate.getMonth() + 1}月${endDate.getDate()}日）`,
    letter_body: `这周你一共记录了 ${recent.length} 篇日记（陪伴打卡 ${activeDates.size} 天），最常出现的心情是「${dominantMood}」。Vonnie 帮你挑出了最值得回味的片段：`,
    closing_note: `你和 Vonnie 目前处于「${growth.stage}」阶段，下周也一起把平凡日子温柔珍藏。`,
    companion_growth: growth,
  };
}

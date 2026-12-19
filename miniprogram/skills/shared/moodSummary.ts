// 微信独立分包不能引用主包。此文件与另一包同名文件由契约测试校验一致。
// 按北京时间的自然日窗口统计，日期键由记录本身的业务时区确定。
export function summarizeMoods(days: number, rows: { date: string; mood: string }[], now = Date.now()) {
  const today = now + 8 * 3600000;
  const end = new Date(today).toISOString().slice(0, 10);
  const start = new Date(today - (days - 1) * 86400000).toISOString().slice(0, 10);
  const dates = new Set<string>();
  const counts = new Map<string, number>();
  let entryCount = 0;
  for (const { date, mood } of rows) {
    if (!date || date < start || date > end) continue;
    dates.add(date);
    counts.set(mood, (counts.get(mood) || 0) + 1);
    entryCount++;
  }
  const moodDistribution = Array.from(counts, ([mood, count]) => ({
    mood, count, percent: Math.round(count * 1000 / entryCount) / 10,
  })).sort((a, b) => b.count - a.count || a.mood.localeCompare(b.mood));
  return {
    periodLabel: `最近 ${days} 天`, start, end, entryCount, activeDays: dates.size,
    dominantMood: moodDistribution[0]?.mood || "暂无",
    dominantPercent: moodDistribution[0]?.percent || 0, moodDistribution,
  };
}

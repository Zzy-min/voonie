// utils/apiAdapter.ts - 后端 RawComicDiary 到前端 DiaryItem 契约适配层
import type { DiaryItem, DiaryPanel, RawComicDiary } from "./apiTypes";

export function formatDateLabel(iso?: string): string {
  if (typeof iso !== "string" || !iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  const days = ["日", "一", "二", "三", "四", "五", "六"];
  return `${d.getMonth() + 1}月${d.getDate()}日 · 星期${days[d.getDay()]}`;
}

export function mapDiary(raw: RawComicDiary): DiaryItem {
  if (!raw || typeof raw !== "object") {
    return {
      id: "",
      entry_id: "",
      title: "未命名手帐",
      summary: "",
      mood: "平静",
      full_content: "",
      created_at: "",
      panels: [],
      is_public: false,
    };
  }

  const rawPanels = Array.isArray(raw.panels) ? raw.panels : [];
  const panels: DiaryPanel[] = rawPanels.map((p, idx) => ({
    id: `panel-${(p && p.panel_id) || idx + 1}`,
    position: (p && p.panel_id) || idx + 1,
    title: (p && p.scene_desc) || "回忆画面",
    scene_prompt: `${(p && p.scene_desc) || ""} ${(p && p.character_action) || ""}`.trim(),
    narration: (p && (p.narration || p.speech_bubble?.text)) || "",
    dialogue: p && p.speech_bubble ? p.speech_bubble.text : undefined,
    sfx: p ? p.sfx || undefined : undefined,
    image_url: p ? p.image_url || undefined : undefined,
    source_excerpt: p ? p.source_excerpt || undefined : undefined,
    anchor_text: p ? p.anchor_text || undefined : undefined,
  }));

  const emotion = (raw.emotion && typeof raw.emotion === "object") ? raw.emotion : ({} as any);
  const moodLabel = emotion.emotion_label_zh || "平静";
  const organized = raw.organized_diary || raw.raw_transcript || "";

  return {
    id: raw.job_id || raw.task_id || "",
    entry_id: raw.entry_id || raw.task_id || "",
    title: raw.title || "未命名手帐",
    summary: emotion.analysis || moodLabel,
    mood: moodLabel,
    mood_score: Number.isFinite(emotion.mood_score) ? emotion.mood_score : undefined,
    secondary_mood: emotion.secondary_emotion || undefined,
    emotion_intensity: Number.isFinite(emotion.emotion_intensity) ? emotion.emotion_intensity : undefined,
    emotion_confidence: Number.isFinite(emotion.confidence) ? emotion.confidence : undefined,
    companion_note: raw.companion_note || undefined,
    // 编辑、分享和广场都只使用日记正文，不混入 Vonnie 回答或情绪分析。
    full_content: organized,
    created_at: raw.created_at || "",
    date_label: formatDateLabel(raw.created_at),
    panels,
    is_public: false, // 后端暂无公开字段时坚持默认私密，避免客户端误判为公开
    edit_version: Number.isFinite(raw.edit_version) ? raw.edit_version : 0,
    entry_date: raw.entry_date || undefined,
    timezone: raw.timezone || undefined,
    updated_at: raw.updated_at || undefined,
    reference_images: (Array.isArray(raw.reference_images) ? raw.reference_images : []).filter(Boolean).map((item) => ({
      id: item.id,
      image_url: item.image_url,
      reference_type: item.reference_type,
      include_in_content: item.include_in_content,
      paragraph_anchor: item.paragraph_anchor || undefined,
    })),
  };
}

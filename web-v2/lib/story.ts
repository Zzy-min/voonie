import { mediaUrl, type DiaryRecord, type JobStatus } from "./api";

export type StoryPage = {
  jobId?: string;
  entryId?: string;
  title: string;
  mood: string;
  note: string;
  dateLabel: string;
  dateKey: string;
  cover?: string | null;
  rawTranscript?: string;
  emotionCurve?: Array<{ label: string; intensity: number; evidence: string }>;
  keyQuote?: string | null;
  isTextOnly?: boolean;
  pages: Array<{
    text: string;
    imageUrl?: string | null;
    panelNo?: number;
    sourceExcerpt?: string;
    anchorText?: string;
    emotionLabel?: string;
    visualReason?: string;
    pageType?: "visual" | "graphic_text" | "text_only" | "memory";
  }>;
};

function parseStoryDate(value?: string): Date {
  if (!value) return new Date();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (dateOnly) {
    return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
  }
  return new Date(value);
}

export function formatDateLabel(value?: string) {
  const date = parseStoryDate(value);
  if (Number.isNaN(date.getTime())) return "刚刚";
  return date.toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
}

export function formatDateKey(value?: string) {
  const date = parseStoryDate(value);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatDateKeyLabel(value: string) {
  const [, month, day] = value.split("-").map(Number);
  return month && day ? `${month}月${day}日` : value;
}

export function toStory(diary: DiaryRecord): StoryPage {
  const storyDate = diary.entry_date || diary.created_at;
  const isTextOnly = diary.job_id?.startsWith("note-") ?? false;
  const rawTranscript = diary.organized_diary || diary.raw_transcript;
  const pages = diary.panels.map((panel, index) => {
    const text = panel.source_excerpt || panel.anchor_text || panel.narration || panel.speech_bubble?.text || diary.companion_note;
    const pageType: "visual" | "graphic_text" = text.length > 30 ? "graphic_text" : "visual";
    return {
      text,
      imageUrl: mediaUrl(panel.image_url),
      panelNo: index + 1,
      sourceExcerpt: panel.source_excerpt,
      anchorText: panel.anchor_text,
      emotionLabel: panel.emotion_label,
      visualReason: panel.visual_reason,
      pageType,
    };
  });
  return {
    jobId: diary.job_id,
    entryId: diary.entry_id,
    title: diary.title,
    mood: `${diary.emotion.emotion_label_zh} ${diary.emotion.mood_score * 10}%`,
    note: diary.companion_note,
    dateLabel: formatDateLabel(storyDate),
    dateKey: formatDateKey(storyDate),
    cover: mediaUrl(diary.panels[0]?.image_url ?? diary.composite_comic_url),
    rawTranscript,
    emotionCurve: diary.emotion_curve,
    keyQuote: diary.key_quote,
    isTextOnly,
    pages: isTextOnly ? [{ text: rawTranscript || diary.title, pageType: "text_only" }] : pages,
  };
}

export function jobToStory(job: JobStatus): StoryPage {
  const result = job.result!;
  return toStory({
    job_id: job.job_id,
    entry_id: result.entry_id,
    title: result.title ?? "今天的日记",
    companion_note: result.companion_note ?? "",
    emotion: {
      emotion_label_zh: result.emotion?.emotion_label_zh ?? "记录",
      mood_score: result.emotion?.mood_score ?? 7,
    },
    panels: result.panels ?? [],
    organized_diary: result.organized_diary,
    emotion_curve: result.emotion_curve,
    key_quote: result.key_quote,
    composite_comic_url: result.composite_comic_url,
    created_at: new Date().toISOString(),
    raw_transcript: result.raw_transcript,
  });
}

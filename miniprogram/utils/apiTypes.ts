// utils/apiTypes.ts - Voling 微信小程序 API 契约类型与错误定义
export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface UserProfile {
  id: string;
  email?: string | null;
  phone?: string | null;
  nickname: string;
  quote?: string;
  quote_note?: string;
  created_at?: string;
  companion_days?: number;
  wechat_bound?: boolean;
  guest_generations_remaining?: number | null;
}

export interface UserPreferences {
  user_id: string;
  nickname: string;
  quote: string;
  quote_note: string;
  memory_opt_in: boolean;
}

export interface RawComicDiary {
  task_id: string;
  job_id?: string | null;
  entry_id?: string | null;
  title: string;
  raw_transcript: string;
  organized_diary: string;
  emotion: {
    primary_emotion: string;
    secondary_emotion?: string | null;
    emotion_label_zh: string;
    mood_score: number;
    emotion_intensity?: number;
    confidence?: number;
    analysis: string;
  };
  emotion_curve: Array<{ label: string; intensity: number; evidence: string }>;
  key_quote?: string | null;
  panels: Array<{
    panel_id: number;
    shot_type?: string;
    scene_desc: string;
    character_action?: string;
    narration?: string | null;
    speech_bubble?: { text: string; bubble_type?: string } | null;
    sfx?: string | null;
    image_url?: string | null;
    source_excerpt?: string;
    anchor_text?: string;
  }>;
  composite_comic_url?: string | null;
  companion_note: string;
  created_at: string;
  edit_version?: number;
  entry_date?: string | null;
  timezone?: string | null;
  updated_at?: string | null;
  reference_images?: Array<{
    id: string;
    image_url: string;
    reference_type: string;
    include_in_content: boolean;
    paragraph_anchor?: string | null;
  }>;
}

export interface DiaryPanel {
  id: string;
  position: number;
  title: string;
  scene_prompt: string;
  narration: string;
  dialogue?: string;
  sfx?: string;
  image_url?: string;
  source_excerpt?: string;
  anchor_text?: string;
}

export interface DiaryItem {
  id: string;
  entry_id: string;
  title: string;
  summary: string;
  mood: string;
  mood_score?: number;
  secondary_mood?: string;
  emotion_intensity?: number;
  emotion_confidence?: number;
  companion_note?: string;
  full_content: string;
  created_at: string;
  date_label?: string;
  panels: DiaryPanel[];
  tags?: string[];
  is_public?: boolean;
  edit_version?: number;
  entry_date?: string;
  timezone?: string;
  updated_at?: string;
  reference_images?: Array<{ id: string; image_url: string; reference_type: string; include_in_content: boolean; paragraph_anchor?: string }>;
}

export interface SharePost {
  id: string;
  artifact_id: string;
  author: string;
  caption: string;
  tags: string[];
  mood: string;
  image_url?: string | null;
  is_public: boolean;
  hide_date: boolean;
  created_at: string;
  likes: number;
  collects: number;
  is_liked: boolean;
  is_collected: boolean;
  is_owner: boolean;
}

export interface CharacterReference {
  id: string;
  kind: string;
  media_key: string;
  width: number;
  height: number;
  moderation_status: string;
}

export interface CharacterItem {
  id: string;
  name: string;
  appearance_prompt: string;
  style_preset: "chibi_manga" | "warm_watercolor" | "retro_comic";
  version: number;
  references: CharacterReference[];
}

export interface PublicShareDetail {
  id: string;
  artifact_id: string;
  author: string;
  title: string;
  content: string;
  mood: string;
  image_urls: string[];
  created_at: string;
  is_owner: boolean;
}

export interface JobStatus {
  job_id: string;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  stage: string;
  progress: number;
  error?: string | null;
  result?: any;
  finished_at?: string | null;
}

export interface CompanionGrowth {
  total_diaries: number;
  streak_days: number;
  stage: string;
  unlocked_items: string[];
  next_milestone: number;
}

export interface WeeklyLetter {
  period_days: number;
  start_date: string;
  end_date: string;
  entry_count: number;
  active_days: number;
  dominant_mood: string;
  mood_breakdown: Record<string, number>;
  highlights: string[];
  title: string;
  letter_body: string;
  closing_note: string;
  companion_growth: CompanionGrowth;
}

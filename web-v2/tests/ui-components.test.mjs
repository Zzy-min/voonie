import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const vite = await createServer({
  appType: "custom",
  configFile: false,
  root,
  resolve: { alias: { "@": root } },
  server: { middlewareMode: true },
});

after(async () => {
  await vite.close();
});

async function readCssTree(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const contents = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        return readCssTree(entryPath);
      }
      return entry.name.endsWith(".css") ? readFile(entryPath, "utf8") : "";
    }),
  );
  return contents.join("\n");
}

test("voice recording exposes live status, finish, and cancel controls", async () => {
  const source = await readFile(path.join(root, "app", "page.tsx"), "utf8");

  assert.match(source, /role="status"/);
  assert.match(source, /正在监听/);
  assert.match(source, /正在等待麦克风权限/);
  assert.match(source, /结束并识别/);
  assert.match(source, /取消录音/);
  assert.match(source, /recordingSeconds/);
  assert.match(source, /SpeechRecognition/);
  assert.match(source, /麦克风监听已中断/);
  assert.match(source, /speechFinalTextRef/);
  assert.match(source, /event\.resultIndex/);
  assert.match(source, /result\.isFinal/);
  assert.match(source, /requestVersion === microphoneRequestRef\.current/);
  assert.match(source, /speechRecognitionRef\.current !== recognition/);
  assert.match(source, /Could not resume Web Speech API/);
  assert.match(source, /recordingActiveRef\.current/);
  assert.match(source, /recorderRef\.current !== recorder/);
  assert.match(source, /const showCreateScreen = \(\) => \{\s*screenRef\.current = "create";\s*setScreen\("create"\);/);
  assert.match(source, /setCreateError\(""\);\s*requestingMicrophoneRef\.current = true;/);
  assert.match(source, /mountedRef\.current = true/);
  assert.match(source, /requestingMicrophone \|\| recording/);
  assert.match(source, /MediaRecorder\.isTypeSupported/);
  assert.match(source, /audioBitsPerSecond:\s*48_000/);
  assert.match(source, /new MediaRecorder\(stream, recorderOptions\)/);
  assert.match(
    source,
    /if \(discard\) \{[\s\S]*setDiaryText\(speechBaseTextRef\.current\)/,
    "cancelling a recording must restore the text that existed before recognition started",
  );
});

test("illustrated diary keeps one reading flow and anchors images to diary text", async () => {
  const source = await readFile(path.join(root, "app", "page.tsx"), "utf8");
  const api = await readFile(path.join(root, "lib", "api.ts"), "utf8");

  const story = await readFile(path.join(root, "lib", "story.ts"), "utf8");
  assert.match(source, /图文日记/);
  assert.match(source, /emotionCurve/);
  assert.match(source, /anchorText/);
  assert.match(source, /sourceExcerpt/);
  assert.match(story, /panel\.source_excerpt \|\| panel\.anchor_text \|\| panel\.narration/);
  assert.match(source, /已记录.*篇日记/);
  assert.match(source, /生成图文日记/);
  assert.doesNotMatch(source, /浏览模式切换/);
  assert.doesNotMatch(source, /翻页绘本/);
  assert.match(api, /organized_diary/);
  assert.match(api, /emotion_curve/);
});

test("web diary can regenerate one illustration without replacing the whole diary", async () => {
  const source = await readFile(path.join(root, "app", "page.tsx"), "utf8");
  const api = await readFile(path.join(root, "lib", "api.ts"), "utf8");

  assert.match(source, /handleRegeneratePanel/);
  assert.match(source, /重绘此幕/);
  assert.match(source, /regeneratingPanel === item\.index/);
  assert.match(api, /\/diaries\/\$\{jobId\}\/panels\/\$\{panelNo\}\/regenerate/);
  assert.match(api, /custom_prompt/);
});

test("calendar filters diary records by full local date instead of day number", async () => {
  const source = await readFile(path.join(root, "app", "page.tsx"), "utf8");

  assert.match(source, /dateKey: formatDateKey\(storyDate\)/);
  assert.match(source, /record\.dateKey === calendarDateFilter/);
  assert.match(source, /const monthKey = `\$\{year\}-\$\{String\(month \+ 1\)\.padStart\(2, "0"\)\}`/);
  assert.match(source, /calendarDateFilter === dayKey/);
  assert.doesNotMatch(source, /r\.dateLabel\.includes\(calendarDateFilter\)/);
  assert.doesNotMatch(source, /setCalendarDateFilter\(`\$\{dayNum\}日`\)/);
});

test("calendar supports year and month navigation and scopes the record list", async () => {
  const source = await readFile(path.join(root, "app", "page.tsx"), "utf8");

  assert.match(source, /aria-label="选择年份"/);
  assert.match(source, /aria-label="选择月份"/);
  assert.match(source, /aria-label="查看上个月"/);
  assert.match(source, /aria-label="查看下个月"/);
  assert.match(source, /record\.dateKey\.startsWith\(`\$\{monthKey\}-`\)/);
  assert.match(source, /setCalendarDateFilter\(null\)/);
});

test("uses the cleaned Voonie v2 identity assets without repeating sprite cells", async () => {
  const source = await readFile(path.join(root, "app", "page.tsx"), "utf8");

  assert.match(source, /voonie-mascot-main-v2\.png/);
  assert.match(source, /voonie-mascot-poses-v2\.png/);
  assert.match(source, /backgroundRepeat:\s*"no-repeat"/);
});

test("image generation failures keep provider internals out of the UI", async () => {
  const { friendlyGenerationError } = await vite.ssrLoadModule("/lib/api.ts");
  const message = friendlyGenerationError(
    "HTTPStatusError: Client error '400 Bad Request' for url 'https://ark.cn-beijing.volces.com/api/v3/images/generations'",
  );

  assert.match(message, /日记文字已保留/);
  assert.doesNotMatch(message, /HTTPStatusError|ark\.cn-beijing|images\/generations/);
});

test("mobile experience uses safe areas, bottom navigation, and dedicated memory views", async () => {
  const source = await readFile(path.join(root, "app", "page.tsx"), "utf8");
  const css = await readFile(path.join(root, "app", "globals.css"), "utf8");
  const layout = await readFile(path.join(root, "app", "layout.tsx"), "utf8");

  assert.match(source, /className="mobile-bottom-nav"/);
  assert.match(source, /"history"/);
  assert.match(source, /"search"/);
  assert.match(source, /className="memory-feed"/);
  assert.match(source, /className="mobile-search-surface"/);
  assert.match(source, /window\.scrollTo\(\{ top: 0/);
  assert.match(css, /env\(safe-area-inset-bottom/);
  assert.match(css, /100dvh/);
  assert.match(css, /@media \(width <= 767px\)/);
  assert.match(css, /--touch-target: 44px/);
  assert.match(
    css,
    /\.story-workspace \.flow-topbar\s*\{[^}]*box-sizing:\s*border-box/s,
  );
  assert.match(
    css,
    /\.story-workspace \.save-story-btn-top\s*\{[^}]*box-sizing:\s*border-box/s,
  );
  assert.match(layout, /viewportFit: "cover"/);
});

test("mobile journal header keeps destructive actions in an overflow menu", async () => {
  const source = await readFile(path.join(root, "app", "page.tsx"), "utf8");
  const css = await readFile(path.join(root, "app", "globals.css"), "utf8");

  assert.match(source, /className="story-more-btn"/);
  assert.match(source, /aria-expanded=\{storyMenuOpen\}/);
  assert.match(source, /className="story-action-menu"/);
  assert.match(source, /save-label-mobile[^>]*>完成<\/span>/);
  assert.match(source, /className="flow-back-btn"[^>]*type="button"/);
  assert.match(source, /className="save-story-btn-top"[^>]*type="button"/);
  assert.match(css, /\.story-workspace \.delete-story-btn-top\s*\{[^}]*display:\s*none/s);
  assert.match(css, /\.story-action-menu\s*\{[^}]*position:\s*absolute/s);
  assert.match(css, /\.story-workspace \.flow-topbar\s*\{[^}]*max-width:\s*100vw/s);
});

test("emits Voonie's responsive flow and loading styles", async () => {
  const css = await readCssTree(path.join(root, "dist"));

  assert.match(css, /\.voice-diary-card/);
  assert.match(css, /\.generating-state/);
  assert.match(css, /\.storybook-scene img/);
  assert.match(css, /@media \(width<=760px\)/);
  assert.match(css, /@keyframes loading-bar/);
});

test("forwards progress semantics to the primitive", async () => {
  const { Progress } = await vite.ssrLoadModule("/components/ui/progress.tsx");
  const html = renderToStaticMarkup(React.createElement(Progress, { value: 37 }));

  assert.match(html, /aria-valuenow="37"/);
  assert.match(html, /aria-valuetext="37%"/);
  assert.match(html, /data-state="loading"/);
});

test("labels authentication fields for password managers", async () => {
  const { AuthModal } = await vite.ssrLoadModule("/components/AuthModal.tsx");
  const html = renderToStaticMarkup(
    React.createElement(AuthModal, {
      open: true,
      onClose() {},
      onSuccess() {},
      initialMode: "login",
    }),
  );

  assert.match(html, /autocomplete="email"/i);
  assert.match(html, /autocomplete="current-password"/i);
  assert.doesNotMatch(html, /aria-label="显示密码"[^>]*tabindex="-1"/);
});

test("emits chart themes for the starter's media dark mode", async () => {
  const { ChartStyle } = await vite.ssrLoadModule("/components/ui/chart.tsx");
  const html = renderToStaticMarkup(
    React.createElement(ChartStyle, {
      id: "contract",
      config: {
        latency: { theme: { light: "#ffffff", dark: "#000000" } },
      },
    }),
  );

  assert.match(html, /\[data-chart=contract\]/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
  assert.doesNotMatch(html, /\.dark/);
});

test("renders sidebar skeletons deterministically", async () => {
  const { SidebarMenuSkeleton } = await vite.ssrLoadModule(
    "/components/ui/sidebar.tsx",
  );
  const first = renderToStaticMarkup(React.createElement(SidebarMenuSkeleton));
  const second = renderToStaticMarkup(React.createElement(SidebarMenuSkeleton));

  assert.equal(first, second);
  assert.match(first, /--skeleton-width:70%/);
});

test("quick notes keep their transcript, date and note id without comic controls", async () => {
  const { toStory } = await vite.ssrLoadModule("/lib/story.ts");
  const diary = {
    job_id: "note-e", entry_id: "e", panels: [], title: "今天",
    raw_transcript: "今天下雨了", created_at: "2026-12-14T12:00:00",
    emotion: { emotion_label_zh: "平静", mood_score: 7 },
  };
  const note = toStory(diary);
  assert.equal(note.isTextOnly, true);
  assert.equal(note.jobId, "note-e");
  assert.equal(note.dateKey, "2026-12-14");
  assert.deepEqual(note.pages, [{ text: diary.raw_transcript, pageType: "text_only" }]);
  assert.equal(toStory({ ...diary, job_id: "comic" }).isTextOnly, false);
});

test("refresh outages never initiate guest registration", async (t) => {
  const api = await vite.ssrLoadModule("/lib/api.ts?outage");
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path) => {
    calls.push(path);
    return new Response(null, { status: path.endsWith("/me") ? 401 : 503 });
  });
  await assert.rejects(api.ensureSession(), { status: 503 });
  assert.deepEqual(calls, ["/api/v1/auth/me", "/api/v1/auth/refresh"]);
});

test("shared startup retries expired cookies once and deletes through one endpoint", async (t) => {
  const api = await vite.ssrLoadModule("/lib/api.ts?startup");
  const calls = [];
  t.mock.method(globalThis, "fetch", async (path, init) => {
    calls.push([init.method ?? "GET", path]);
    if (calls.length === 1) return new Response(null, { status: 401 });
    if (path.endsWith("/me")) return Response.json({ id: "user" });
    return new Response(null, { status: 204 });
  });
  const users = await Promise.all([api.ensureSession(), api.ensureSession()]);
  assert.deepEqual(users, [{ id: "user" }, { id: "user" }]);
  await api.deleteStory("job", "e");
  await api.deleteStory("note-e", "e");
  await api.deleteStory(undefined, "e");
  assert.deepEqual(calls, [
    ["GET", "/api/v1/auth/me"], ["POST", "/api/v1/auth/refresh"], ["GET", "/api/v1/auth/me"],
    ["DELETE", "/api/v1/diaries/job"], ["DELETE", "/api/v1/diaries/note-e"], ["DELETE", "/api/v1/entries/e"],
  ]);
});

test("job SSE supports named events split across chunks, cancellation and polling fallback", async (t) => {
  const api = await vite.ssrLoadModule("/lib/api.ts?stream");
  const calls = [];
  const progress = [];
  const data = new TextEncoder().encode(
    'event: rendering\ndata: {"job_id":"j","stage":"插图","status":"running"}\n\nevent: done\ndata: {"job_id":"j","status":"done"}\n\n',
  );
  t.mock.method(globalThis, "fetch", async (path) => {
    calls.push(path);
    if (path.endsWith("/me")) return Response.json({ id: "user" });
    if (path.endsWith("/j/events")) return new Response(new ReadableStream({
      start(controller) {
        for (const byte of data) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    }), { headers: { "content-type": "text/event-stream; charset=utf-8" } });
    if (path.endsWith("/events")) return new Response(null, { status: 404 });
    return Response.json({ job_id: "k", status: "failed" });
  });
  assert.equal((await api.waitForJob("j", (job) => progress.push(job))).status, "done");
  assert.equal(progress[0].stage, "插图");
  assert.equal((await api.waitForJob("k")).status, "failed");
  await assert.rejects(api.waitForJob("cancel", undefined, AbortSignal.abort()), { name: "AbortError" });
  assert.deepEqual(calls, ["/api/v1/auth/me", "/api/v1/jobs/j/events", "/api/v1/jobs/k/events", "/api/v1/jobs/k"]);
});

test("account switch and logout clear records and ignore superseded loads", async () => {
  const pageSrc = await readFile(path.join(root, "app/page.tsx"), "utf8");
  assert.match(pageSrc, /const clearAccountView = useCallback\(\(\) => \{\s*loadGenerationRef\.current \+= 1;\s*setRecords\(\[\]\);\s*setCurrentStory\(null\);/);
  assert.match(pageSrc, /const generation = \+\+loadGenerationRef\.current;/);
  assert.match(pageSrc, /if \(generation !== loadGenerationRef\.current\) return;/);
  assert.match(pageSrc, /await logoutUser\(\);\s*setCurrentUser\(null\);\s*clearAccountView\(\);/);
  assert.match(pageSrc, /onSuccess=\{\(user\) => \{\s*setCurrentUser\(user\);\s*clearAccountView\(\);/);
});

test("R3-7 & R3-12: AuthModal clears password, deleteMyData keeps credentials on failure, mediaUrl & formatDateKey stay safe", async (t) => {
  const authSrc = await readFile(path.join(root, "components/AuthModal.tsx"), "utf8");
  assert.match(authSrc, /setPassword\(""\);\s*setConfirmPassword\(""\);/);

  const api = await vite.ssrLoadModule("/lib/api.ts?r3");
  assert.equal(api.mediaUrl("//evil.example/x.png"), "");
  assert.equal(api.mediaUrl("data:image/png;base64,AAA"), "data:image/png;base64,AAA");

  const store = new Map([["voonie-device-id", "d1"], ["voonie-device-secret", "s1"]]);
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ detail: "boom" }), { status: 500 }));
  await assert.rejects(api.deleteMyData());
  assert.equal(store.get("voonie-device-secret"), "s1");

  const story = await vite.ssrLoadModule("/lib/story.ts?r3");
  assert.equal(story.formatDateKey("2026-12-14"), "2026-12-14");
});

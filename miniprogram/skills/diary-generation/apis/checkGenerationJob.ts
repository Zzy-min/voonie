// skills/diary-generation/apis/checkGenerationJob.ts — 查询绘本生成进度并在 done 时返回阅读页蓝链
export {};
const { ensureSkillAuth } = require("../../shared/authMiddleware.js");
const { skillRequest } = require("../../shared/apiClient.js");

(module as any).exports = async function checkGenerationJob(args: Record<string, any> = {}) {
  const allowed = ["jobId"];
  if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some((k) => !allowed.includes(k))) {
    return { isError: true, content: [{ type: "text", text: "参数无效；请提供有效的生成任务 jobId。" }] };
  }
  const jobId = typeof args.jobId === "string" ? args.jobId.trim() : "";
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(jobId)) {
    return { isError: true, content: [{ type: "text", text: "jobId 格式无效。" }] };
  }

  const auth = await ensureSkillAuth();
  if (!auth.ok) return auth.response;

  let job: any;
  try {
    job = await skillRequest(`/api/v1/jobs/${encodeURIComponent(jobId)}`);
  } catch (err: any) {
    const isNotFound = err?.statusCode === 404 || /404/.test(String(err?.message || ""));
    return {
      isError: false,
      content: [
        {
          type: "text",
          text: isNotFound
            ? "未找到对应的绘本生成任务，可能尚未创建或已过期。可以点击下方卡片进入生成进度页确认。"
            : "暂时未能查询到生成进度，请稍后再试或点击下方卡片进入进度页查看。",
        },
      ],
      structuredContent: {
        jobId,
        status: isNotFound ? "not_found" : "error",
        title: "查看绘本生成进度",
        pagePath: `/pages/generation/index?jobId=${encodeURIComponent(jobId)}&fromAgent=1`,
      },
      handoff: { query: `jobId=${encodeURIComponent(jobId)}&fromAgent=1` },
    };
  }

  const status = String(job?.status || "unknown");
  const isDone = status === "done" || status === "succeeded";
  const rawProgress = typeof job?.progress === "number" ? job.progress : undefined;
  const progress = rawProgress === undefined ? undefined : (rawProgress <= 1 ? Math.round(rawProgress * 100) : Math.round(rawProgress));
  const diaryId = String(job?.result?.job_id || job?.result?.task_id || job?.diary_id || (isDone ? job?.job_id || jobId : ""));

  if (isDone && diaryId) {
    const title = "打开刚生成的日记绘本";
    const pagePath = `/pages/diary/index?id=${encodeURIComponent(diaryId)}&fromAgent=1`;
    return {
      isError: false,
      content: [{ type: "text", text: "你的日记绘本已经画好啦！点击蓝链或下方卡片即可进入手帐阅读页查看。" }],
      structuredContent: {
        jobId,
        status,
        progress: 100,
        title,
        pagePath,
      },
      handoff: { query: `jobId=${encodeURIComponent(jobId)}&fromAgent=1` },
    };
  }

  if (status === "failed") {
    return {
      isError: false,
      content: [{ type: "text", text: "本次绘本生成遇到了一点小插曲，请点击下方卡片进入进度页点击重试，文字记录已安全保留。" }],
      structuredContent: {
        jobId,
        status,
        title: "查看生成进度并重试",
        pagePath: `/pages/generation/index?jobId=${encodeURIComponent(jobId)}&fromAgent=1`,
      },
      handoff: { query: `jobId=${encodeURIComponent(jobId)}&fromAgent=1` },
    };
  }

  if (status === "cancelled" || status === "canceled") {
    return {
      isError: false,
      content: [{ type: "text", text: "本次绘本生成任务已取消，你的文字草稿已保留。如需重新生成，可点击下方卡片返回写日记页。" }],
      structuredContent: {
        jobId,
        status: "cancelled",
        progress: 0,
        title: "返回写日记页重新生成",
        pagePath: "/pages/record/index?fromAgent=1",
      },
      handoff: { query: `jobId=${encodeURIComponent(jobId)}&fromAgent=1` },
    };
  }

  const stages: Record<string, string> = { planning: "编排绘本", rendering: "绘制插图", finalizing: "合成绘本" };
  const stage = status === "queued" ? "正在排队" : stages[job?.stage] || "处理中";
  return {
    isError: false,
    content: [{ type: "text", text: `本次绘本（${stage}${progress !== undefined ? `，进度 ${progress}%` : ""}），可以稍后再问我或点卡片查看实时进度。` }],
    structuredContent: {
      jobId,
      status,
      stage,
      progress: progress ?? 0,
      title: "查看绘本生成进度",
      pagePath: `/pages/generation/index?jobId=${encodeURIComponent(jobId)}&fromAgent=1`,
    },
    handoff: { query: `jobId=${encodeURIComponent(jobId)}&fromAgent=1` },
  };
};

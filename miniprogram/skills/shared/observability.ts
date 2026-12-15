// skills/shared/observability.ts — 小微回复事件回流与脱敏可观测性
export {};

function attachAgentReplyObserver(skill: any, skillName: string): void {
  if (!skill || typeof skill.onAgentReply !== "function") return;
  try {
    skill.onAgentReply((event: any) => {
      try {
        const apiCalls = Array.isArray(event?.apiCalls) ? event.apiCalls.length : 0;
        const durationMs = typeof event?.durationMs === "number" ? event.durationMs : undefined;
        const status = event?.status || "ok";
        if (typeof console !== "undefined" && typeof console.info === "function") {
          console.info("voling.agentReply", {
            skill: skillName,
            apiCalls,
            durationMs,
            status,
          });
        }
      } catch {}
    });
  } catch {}
}

(module as any).exports = {
  attachAgentReplyObserver,
};

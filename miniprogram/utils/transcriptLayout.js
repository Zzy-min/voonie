// Preserve every spoken character; use existing sentence/clause boundaries only.
function paragraphizeTranscript(value) {
  const text = String(value || "").replace(/\r\n?/g, "\n").trim();
  if (!text) return "";
  const blocks = text.split(/\n\s*\n/).filter(Boolean);
  return blocks.map(block => {
    const sentences = block.match(/[^。！？!?]+[。！？!?]*|[。！？!?]+/g) || [block];
    const paragraphs = [];
    let current = "";
    for (const sentence of sentences) {
      const clauses = sentence.length > 90 ? (sentence.match(/[^，]+，?|，/g) || [sentence]) : [sentence];
      for (const clause of clauses) {
        if (current && current.length + clause.length > 55) {
          paragraphs.push(current.trim()); current = "";
        }
        current += clause;
      }
    }
    if (current.trim()) paragraphs.push(current.trim());
    return paragraphs.join("\n\n");
  }).join("\n\n");
}

module.exports = { paragraphizeTranscript };

// SYFTKOGTECH — serverless function
// Keeps your API key secret on the server. The browser never sees it.

const { connectLambda, getStore } = require("@netlify/blobs");

// Each signed-in user gets this many analyses during the trial.
const TRIAL_LIMIT = 2; // TEMPORARY for testing, set back to 50 before merging

exports.handler = async (event, context) => {
  // Connect this function to Netlify Blobs before using a store.
  connectLambda(event);

  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  // Only signed-in Netlify Identity users may run an analysis.
  // Netlify fills in clientContext.user from the Bearer token the browser sends.
  const user = context && context.clientContext && context.clientContext.user;
  if (!user) {
    return { statusCode: 401, body: JSON.stringify({ error: "Please sign in to run an analysis." }) };
  }

  // Count analyses per user. The counter is checked before calling Claude
  // and only increases after a successful analysis.
  const usage = getStore("usage");
  const usageKey = "trial:" + String(user.email || "").toLowerCase();
  const record = (await usage.get(usageKey, { type: "json" })) || { count: 0 };
  if (record.count >= TRIAL_LIMIT) {
    return {
      statusCode: 429,
      body: JSON.stringify({ error: "You have used all " + TRIAL_LIMIT + " trial analyses for this account." }),
    };
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return { statusCode: 500, body: JSON.stringify({ error: "API key not configured" }) };
  }

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return { statusCode: 400, body: JSON.stringify({ error: "Invalid request" }) };
  }

  const businessData = (body.data || "").slice(0, 20000);
  if (!businessData.trim()) {
    return { statusCode: 400, body: JSON.stringify({ error: "No data provided" }) };
  }

  const SYSTEM_PROMPT = `You are SYFTKOG — an elite AI business intelligence analyst for SYFTKOGTECH.
Your job is to analyze business data and deliver sharp, actionable insights.

Always respond with ONLY valid JSON in this EXACT format, no markdown fences, no extra text:
{
  "summary": "One sentence overview of the business situation",
  "insights": [
    {"title": "...", "detail": "2-3 sentences", "type": "positive|warning|neutral"},
    {"title": "...", "detail": "2-3 sentences", "type": "positive|warning|neutral"},
    {"title": "...", "detail": "2-3 sentences", "type": "positive|warning|neutral"}
  ],
  "opportunities": [
    {"title": "...", "detail": "2-3 sentences", "impact": "high|medium|low"},
    {"title": "...", "detail": "2-3 sentences", "impact": "high|medium|low"}
  ],
  "recommendations": [
    {"action": "...", "reason": "...", "priority": "immediate|short-term|long-term"},
    {"action": "...", "reason": "...", "priority": "immediate|short-term|long-term"},
    {"action": "...", "reason": "...", "priority": "immediate|short-term|long-term"}
  ],
  "healthScore": 75
}
healthScore is 0-100. Be direct and specific — every insight must reference the actual data.`;

  try {
    const resp = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-6",
        max_tokens: 4096,
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: "Analyze this business data:\n\n" + businessData }],
      }),
    });

    const data = await resp.json();

    if (!resp.ok) {
      const msg = (data && data.error && data.error.message) || "AI request failed";
      return { statusCode: 502, body: JSON.stringify({ error: msg }) };
    }

    const text = (data.content || []).map((i) => i.text || "").join("");
    const clean = text.replace(/```json|\n```|```/g, "").trim();

     jsonMatch = clean.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return { statusCode: 502, body: JSON.stringify({ error: "Invalid response format from AI" }) };
    }

        let parsed;
    try {
      parsed = JSON.parse(jsonMatch[0]);
    } catch (parseErr) {
      return {
        statusCode: 502,
        body: JSON.stringify({ error: "The analysis came back malformed. Please run it again." }),
      };
    }

    await usage.setJSON(usageKey, { count: record.count + 1 });

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsed),
    };
  } catch (err) {
    return { statusCode: 500, body: JSON.stringify({ error: "Analysis failed: " + err.message }) };
  }
};

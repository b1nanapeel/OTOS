import { GoogleGenerativeAI } from "@google/generative-ai";

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
};

// List of models to try, in order of preference
const MODELS_TO_TRY = [
  'gemini-2.0-flash',
  'gemini-2.0-flash-exp',
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
];

// Try each model until one works
async function generateReminderWithRetry(genAI, prompt) {
  let lastError = null;
  
  for (const modelName of MODELS_TO_TRY) {
    try {
      console.log(`[OTOS] Attempting model: ${modelName}`);
      const model = genAI.getGenerativeModel({ model: modelName });
      const result = await model.generateContent(prompt);
      const text = await result.response.text();
      console.log(`[OTOS] ✓ Success with ${modelName}: ${text.substring(0, 60)}`);
      return text;
    } catch (err) {
      lastError = err;
      console.log(`[OTOS] ✗ ${modelName} failed: ${err?.message?.split('\n')[0] || err}`);
    }
  }
  
  throw new Error(`All ${MODELS_TO_TRY.length} models failed. Last: ${lastError?.message || lastError}`);
}

export async function OPTIONS(request) {
  return new Response(null, {
    status: 200,
    headers: CORS_HEADERS,
  });
}

export async function POST(request) {
  console.log('[OTOS] POST /api/get-reminder called');
  
  try {
    const body = await request.json();
    const { calendar_events } = body || {};

    // Validate input
    if (!calendar_events || (Array.isArray(calendar_events) && calendar_events.length === 0)) {
      console.warn('[OTOS] No calendar_events in request body');
      return new Response(
        JSON.stringify({ message: "No calendar events provided." }),
        { status: 400, headers: CORS_HEADERS }
      );
    }

    // Build events summary
    let eventsText = '';
    if (Array.isArray(calendar_events)) {
      eventsText = calendar_events
        .map((ev) => {
          if (!ev) return null;
          if (typeof ev === 'string') return ev;
          const summary = ev.summary || 'Event';
          const time = ev.start?.dateTime || ev.start?.date || 'unknown';
          return `${summary} (${time})`;
        })
        .filter(Boolean)
        .join('; ');
    } else {
      eventsText = String(calendar_events);
    }

    console.log(`[OTOS] Events: ${eventsText.substring(0, 100)}`);

    // Filter events to only include upcoming/relevant ones (within next 8 hours, OR within 15 mins BEFORE start)
    const now = new Date();
    const eightHoursFromNow = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    
    const relevantEvents = Array.isArray(calendar_events)
      ? calendar_events.filter(ev => {
          if (!ev || !ev.start) return false;
          try {
            const eventStart = new Date(ev.start.dateTime || ev.start.date);
            const fifteenMinutesBefore = new Date(eventStart.getTime() - 15 * 60 * 1000);
            // Include events that are within 15 minutes before start or within 8 hours from now
            return eventStart >= now && eventStart <= eightHoursFromNow;
          } catch (e) {
            console.log(`[OTOS] Error parsing event time: ${e.message}`);
            return false;
          }
        })
      : calendar_events;

    console.log(`[OTOS] Filtered to ${relevantEvents.length} relevant upcoming events (within 8 hours)`);

    // If no relevant events in next 8 hours, use original list for context but note this
    const eventsForAI = relevantEvents.length > 0 ? relevantEvents : calendar_events;

    // Check API key
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      console.error('[OTOS] ERROR: GEMINI_API_KEY not set in environment');
      return new Response(
        JSON.stringify({ message: "Server not configured: missing GEMINI_API_KEY" }),
        { status: 500, headers: CORS_HEADERS }
      );
    }

    // Initialize Generative AI
    const genAI = new GoogleGenerativeAI(apiKey);

    // Get next event details for action item generation
    const nextEvent = Array.isArray(relevantEvents) && relevantEvents.length > 0 
      ? relevantEvents[0] 
      : null;

    // Build prompt that analyzes schedule and generates appropriate tone
    const calendarData = JSON.stringify(eventsForAI, null, 2);
    const currentTime = new Date().toLocaleString('en-US', { 
      timeZone: 'UTC',
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true
    });

    // Detect user's timezone from their calendar data or device
    const userTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Los_Angeles';
    
    const prompt = `Act as a personal productivity coach for a user who needs to avoid distractions. Your tone must be warm, yet firm.

CURRENT TIME: ${currentTime} UTC
USER TIMEZONE: ${userTimezone}

Analyze the user's upcoming schedule, provided below in JSON format:

---SCHEDULE START---
${calendarData}
---SCHEDULE END---

IMPORTANT: Only consider events that are happening NOW or in the NEAR FUTURE (next few hours). Ignore events that are:
- In the past (already ended)
- Very far in the future (more than 8 hours away)
- At unusual times that don't match the current time context

Based on the RELEVANT upcoming events, generate a single, powerful motivational message (2-3 sentences MAX).

Rules for Tone and Grammar:
1. If the schedule contains 3 or more relevant events (or looks busy), the tone must be **calm, stress-reducing, and prioritize focus**. Example: "Take a deep breath. You have a full day ahead, but you've handled this before. Stay focused on what matters most."
2. If the schedule is light (1-2 relevant events), the tone must be **challenging, high-energy, and emphasize seizing the momentum**. Example: "You've got momentum on your side today. Use this focused time to crush your meeting and ride the wave."
3. If no relevant upcoming events, the tone must be **reflective and empowering**. Example: "Define your Most Important Task today. You control your success. Make it count."

CRITICAL REQUIREMENTS:
- MUST be grammatically perfect (no incomplete sentences, no fragments)
- MUST be complete and NOT cut off mid-sentence
- MUST be exactly 2-3 sentences
- MUST NOT include bullet points or formatting
- MUST be motivational and powerful
- MUST end with a period

Format the output as a single, plain text message only.`;

    // Build action item prompt if there's a next event
    let actionItemPrompt = null;
    if (nextEvent && nextEvent.summary) {
      const nextEventTime = nextEvent.start?.dateTime || nextEvent.start?.date || 'soon';
      actionItemPrompt = `CURRENT TIME: ${currentTime} UTC

Act as an ultra-efficient Executive Assistant. Your goal is to defeat procrastination by suggesting the smallest possible first step.

The user's next UPCOMING scheduled task is: [${nextEvent.summary}] starting at [${nextEventTime}].

IMPORTANT: Make sure this event is actually upcoming and relevant to the current time. If the event time doesn't make sense relative to the current time, generate a generic productivity action instead.

Generate a single, hyper-specific action item that the user can realistically complete in 5 minutes or less, which directly contributes to preparing for that event.

CRITICAL REQUIREMENTS:
- MUST start with an action verb (e.g., "Open...", "Write...", "Find...", "Review...", "Prepare...", "Gather...")
- MUST be concrete and actionable, not vague
- MUST be exactly ONE sentence
- MUST be grammatically perfect
- MUST be specific to the actual event

Format as a single, complete sentence with a period at the end.`;
    }

    // Build habit loop interruption prompt with deep personal motivation
    const habitLoopPrompt = `REMOVED - No longer needed. Only motivational message required.`;

    // Generate with retry
    console.log('[OTOS] Starting AI generation with retry logic...');
    let aiMessage = '';
    let actionItem = '';
    try {
      aiMessage = await generateReminderWithRetry(genAI, prompt);
      
      // Also generate action item if we have a next event and a prompt
      if (actionItemPrompt) {
        console.log('[OTOS] Generating 5-minute action item...');
        try {
          actionItem = await generateReminderWithRetry(genAI, actionItemPrompt);
        } catch (actionErr) {
          console.log('[OTOS] Action item generation failed, skipping:', actionErr.message);
          actionItem = '';
        }
      }
    } catch (retryErr) {
      console.error('[OTOS] Retry exhausted:', retryErr.message);
      // Fallback to local message
      const firstEvent = Array.isArray(calendar_events) ? calendar_events[0]?.summary : calendar_events;
      aiMessage = `Stay focused and make the most of your time. You have ${firstEvent || 'work'} coming up.`;
    }

    // Normalize output
    let normalized = String(aiMessage || '')
      .trim()
      .replace(/^["'`\s]+|["'`\s]+$/g, '')
      .replace(/\n+/g, ' ')
      .replace(/\s+/g, ' ');

    // Normalize action item
    let normalizedAction = String(actionItem || '')
      .trim()
      .replace(/^["'`\s]+|["'`\s]+$/g, '')
      .replace(/\n+/g, ' ')
      .replace(/\s+/g, ' ');

    // Enforce reasonable length (2-3 sentences, ~80 words max for motivation to prevent cutoff)
    const words = normalized.split(/\s+/).filter(Boolean);
    if (words.length > 80) {
      // Find the last sentence boundary
      const sentences = normalized.match(/[^.!?]+[.!?]+/g) || [normalized];
      let truncated = '';
      for (const sentence of sentences) {
        if ((truncated + sentence).split(/\s+/).length <= 80) {
          truncated += sentence;
        } else {
          break;
        }
      }
      normalized = truncated.trim() || words.slice(0, 80).join(' ') + '.';
    }

    const actionWords = normalizedAction.split(/\s+/).filter(Boolean);
    if (actionWords.length > 20) {
      normalizedAction = actionWords.slice(0, 20).join(' ') + '.';
    }

    console.log(`[OTOS] Motivation (${words.length} words): ${normalized}`);
    console.log(`[OTOS] Action item: ${normalizedAction}`);

    return new Response(
      JSON.stringify({ 
        message: normalized,
        action: normalizedAction || undefined
      }),
      { status: 200, headers: CORS_HEADERS }
    );
  } catch (err) {
    console.error('[OTOS] ERROR:', err?.message || err);
    return new Response(
      JSON.stringify({ message: `Server error: ${err?.message || 'unknown'}` }),
      { status: 500, headers: CORS_HEADERS }
    );
  }
}

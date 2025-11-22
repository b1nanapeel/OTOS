// OTOS Content Script - Shows productivity overlay on TikTok with AI reminder

console.log('OTOS: Content script loaded');

// Run immediately and also set up periodic checks
function startBlocker() {
  console.log('OTOS: Starting blocker check...');
  runBlocker();
  
  // Also check periodically in case page content changes (Instagram dynamic loading)
  setInterval(() => {
    console.log('OTOS: Periodic check running...');
    runBlocker();
  }, 30000); // Check every 30 seconds
}

// Start immediately if page is ready, otherwise wait
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startBlocker);
} else {
  startBlocker();
}

async function getCalendarEvents(token) {
  const timeMin = new Date();
  const timeZoneOffset = timeMin.getTimezoneOffset() * 60000;
  const today = new Date(timeMin - timeZoneOffset);
  today.setHours(0, 0, 0, 0);
  const isoTime = today.toISOString();

  const url =
    "https://www.googleapis.com/calendar/v3/calendars/primary/events" +
    `?timeMin=${encodeURIComponent(isoTime)}` +
    `&maxResults=5` +
    `&singleEvents=true` +
    `&orderBy=startTime`;

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!res.ok) {
    console.error('Google Calendar API Error:', res.status, res.statusText);
    return [];
  }

  const data = await res.json();

  if (!data.items || data.items.length === 0) {
    return [];
  }

  // Return an array of event objects with summary, start, AND end times
  return data.items.map(evt => ({ 
    summary: evt.summary || '', 
    start: evt.start || {},
    end: evt.end || {}
  }));
}

function runBlocker() {
  // Don't run if overlay is already showing
  if (document.getElementById('otos-blocker-overlay')) {
    console.log('OTOS: Overlay already showing, skipping check');
    return;
  }

  chrome.storage.local.get(['google_token'], async (data) => {
    if (!data.google_token) {
      console.log('OTOS: Missing Google token');
      return;
    }

    try {
      // Get calendar events directly from the client-side (content script)
      console.log('OTOS: Fetching calendar events...');
      const eventsArray = await getCalendarEvents(data.google_token);
      console.log('OTOS: Events received:', eventsArray);

      // Filter for events that are TODAY and currently happening (within time window)
      const now = new Date();
      const todayStart = new Date(now);
      todayStart.setHours(0, 0, 0, 0);
      const todayEnd = new Date(now);
      todayEnd.setHours(23, 59, 59, 999);

      const activeEvents = eventsArray.filter(evt => {
        // Parse event times
        const eventStart = new Date(evt.start?.dateTime || evt.start?.date);
        const eventEnd = new Date(evt.end?.dateTime || evt.end?.date || new Date(eventStart.getTime() + 60 * 60 * 1000));

        // Calculate 15 minutes before event start
        const fifteenMinutesBefore = new Date(eventStart.getTime() - 15 * 60 * 1000);

        // Check if event is today
        const isToday = eventStart >= todayStart && eventStart <= todayEnd;
        
        // Check if current time is WITHIN the event window (between 15 mins before start and end)
        const isCurrentlyActive = now >= fifteenMinutesBefore && now <= eventEnd;

        console.log(`[OTOS] Event "${evt.summary}": isToday=${isToday}, isActive=${isCurrentlyActive}, 15minBefore=${fifteenMinutesBefore.toLocaleTimeString()}, start=${eventStart.toLocaleTimeString()}, end=${eventEnd.toLocaleTimeString()}`);

        // Show blocker if: (1) event is today AND (2) we're currently within the 15-min-before to end window
        return isToday && isCurrentlyActive;
      });

      console.log(`[OTOS] Filtered to ${activeEvents.length} active events for today`);

      // ONLY show overlay if there are ACTIVE calendar events (same day AND current time is within timeframe)
      if (!activeEvents || activeEvents.length === 0) {
        console.log('OTOS: No active events in current timeframe. Not showing blocker.');
        return; // Exit early - no active events means no blocker
      }

      // Double-check overlay isn't showing before proceeding
      if (document.getElementById('otos-blocker-overlay')) {
        console.log('OTOS: Overlay already exists, not creating another');
        return;
      }

      // Try to call our server-side generative API to get a context-aware reminder
      try {
        chrome.storage.local.get(['api_url'], async (store) => {
          const apiUrl = store.api_url;
          if (!apiUrl) {
            console.log('OTOS: No api_url stored; falling back to local message');
            const fallback = `${activeEvents[0].summary || ''}\n\nStay focused. You've got this!`;
            showBlockerOverlay(fallback, activeEvents);
            return;
          }

          try {
            console.log('OTOS: Calling server API for generated reminder...', apiUrl);
            const resp = await fetch(apiUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({ calendar_events: activeEvents })
            });

            if (!resp.ok) {
              console.error('OTOS: Server API returned error', resp.status, resp.statusText);
              const fallback = `${activeEvents[0].summary || ''}\n\nStay focused. You've got this!`;
              showBlockerOverlay(fallback, activeEvents);
              return;
            }

            const data = await resp.json();
            const aiMessage = data?.message || null;
            const actionItem = data?.action || null;

            // If the server responded with a message, use it. Otherwise fallback.
            if (aiMessage) {
              console.log('OTOS: Received AI message from server:', aiMessage);
              console.log('OTOS: Received action item from server:', actionItem);
              showBlockerOverlay(aiMessage, activeEvents, false, actionItem);
            } else {
              console.log('OTOS: No AI message in response, using fallback');
              const fallback = `${activeEvents[0].summary || ''}\n\nStay focused. You've got this!`;
              showBlockerOverlay(fallback, activeEvents);
            }
          } catch (err) {
            console.error('OTOS: Error calling server API:', err);
            const fallback = `${activeEvents[0].summary || ''}\n\nStay focused. You've got this!`;
            showBlockerOverlay(fallback, activeEvents);
          }
        });
      } catch (err) {
        console.error('OTOS: Unexpected error while generating reminder:', err);
        const fallback = `${activeEvents[0].summary || ''}\n\nStay focused. You've got this!`;
        showBlockerOverlay(fallback, activeEvents);
      }
    } catch (err) {
      console.error('OTOS: Error getting calendar events:', err);
      // Don't show error - just log it silently
      // If there's an error, we just don't show the blocker
    }
  });
}

function showBlockerOverlay(message, eventsArray = [], noOverride = false, actionItem = null) {
  // Remove any existing overlay first
  const existingOverlay = document.getElementById('otos-blocker-overlay');
  if (existingOverlay) {
    console.log('OTOS: Removing existing overlay');
    existingOverlay.remove();
  }

  console.log('OTOS: Creating overlay with message:', message);

  // Create main overlay container with soothing red and gold gradient background
  const overlay = document.createElement('div');
  overlay.id = 'otos-blocker-overlay';
  overlay.setAttribute('style', `
    position: fixed !important;
    top: 0 !important;
    left: 0 !important;
    width: 100% !important;
    height: 100% !important;
    background: linear-gradient(135deg, #c08565 0%, #b8764a 50%, #a85c3a 100%) !important;
    backdrop-filter: blur(5px) !important;
    -webkit-backdrop-filter: blur(5px) !important;
    z-index: 2147483647 !important;
    display: flex !important;
    align-items: center !important;
    justify-content: center !important;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif !important;
    margin: 0 !important;
    padding: 0 !important;
  `);

  // Add animation styles
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    @keyframes slideUp {
      from {
        opacity: 0;
        transform: translateY(20px);
      }
      to {
        opacity: 1;
        transform: translateY(0);
      }
    }
    
    @keyframes pulse {
      0%, 100% {
        transform: scale(1);
      }
      50% {
        transform: scale(1.05);
      }
    }
    
    .otos-card {
      animation: slideUp 0.4s ease-out !important;
    }
    
    .otos-padlock {
      animation: pulse 2s ease-in-out infinite !important;
    }
    
    .otos-button {
      transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1) !important;
    }
    
    .otos-button:hover {
      background-color: #c9a56f !important;
      box-shadow: 0 8px 24px rgba(201, 152, 88, 0.3) !important;
      transform: translateY(-2px) !important;
    }
    
    .otos-button:active {
      transform: translateY(0) !important;
    }
  `;
  document.head.appendChild(styleEl);

  // Create centered card container
  const card = document.createElement('div');
  card.className = 'otos-card';
  card.setAttribute('style', `
    background: linear-gradient(135deg, #f5e6d3 0%, #ede0cf 100%) !important;
    padding: 80px 70px !important;
    border-radius: 25px !important;
    box-shadow: 0 20px 60px rgba(0, 0, 0, 0.15), 0 0 40px rgba(201, 152, 88, 0.15) !important;
    max-width: 700px !important;
    width: 92% !important;
    text-align: center !important;
    margin: 0 !important;
  `);

  // Padlock icon
  const padlock = document.createElement('div');
  padlock.className = 'otos-padlock';
  padlock.setAttribute('style', `
    font-size: 60px !important;
    margin-bottom: 40px !important;
    display: block !important;
  `);
  padlock.textContent = '🔒';
  card.appendChild(padlock);

  // Title/Message
  const messageEl = document.createElement('h1');
  messageEl.setAttribute('style', `
    color: #5d3a1f !important;
    font-size: 20px !important;
    font-weight: 600 !important;
    margin: 0 0 30px 0 !important;
    line-height: 1.5 !important;
    letter-spacing: 0.3px !important;
  `);
  messageEl.textContent = message;
  card.appendChild(messageEl);

  // Action item (if available)
  if (actionItem) {
    const actionEl = document.createElement('div');
    actionEl.setAttribute('style', `
      color: #a85c3a !important;
      font-size: 15px !important;
      font-weight: 500 !important;
      margin: 0 0 20px 0 !important;
      padding: 15px 18px !important;
      background-color: rgba(201, 152, 88, 0.2) !important;
      border-radius: 10px !important;
      border-left: 4px solid #c99858 !important;
      line-height: 1.4 !important;
    `);
    actionEl.innerHTML = `<strong>Next Step:</strong> ${actionItem}`;
    card.appendChild(actionEl);
  }

  // Event details if available
  if (eventsArray && eventsArray.length > 0) {
    const event = eventsArray[0];
    const eventDetailsEl = document.createElement('div');
    eventDetailsEl.setAttribute('style', `
      color: #6d4a2c !important;
      font-size: 16px !important;
      margin-bottom: 30px !important;
      padding: 20px !important;
      background-color: rgba(201, 152, 88, 0.15) !important;
      border-radius: 12px !important;
      border-left: 4px solid #c99858 !important;
    `);
    
    try {
      const userTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Los_Angeles';
      const startTime = new Date(event.start?.dateTime || event.start?.date).toLocaleTimeString('en-US', { 
        hour: '2-digit', 
        minute: '2-digit',
        timeZoneName: 'short',
        timeZone: userTimezone
      });
      const endTime = new Date(event.end?.dateTime || event.end?.date).toLocaleTimeString('en-US', { 
        hour: '2-digit', 
        minute: '2-digit',
        timeZoneName: 'short',
        timeZone: userTimezone
      });
      
      eventDetailsEl.innerHTML = `
        <div style="font-weight: 700 !important; color: #5d3a1f !important; margin-bottom: 8px !important; font-size: 18px !important;">${event.summary || 'Upcoming Event'}</div>
        <div style="color: #a87547 !important;">${startTime} - ${endTime}</div>
      `;
    } catch (e) {
      eventDetailsEl.innerHTML = `<div style="font-weight: 700 !important; color: #5d3a1f !important; font-size: 18px !important;">${event.summary || 'Upcoming Event'}</div>`;
    }
    card.appendChild(eventDetailsEl);
  }  // Timer display
  const timerContainer = document.createElement('div');
  timerContainer.setAttribute('style', `
    margin-bottom: 40px !important;
    min-height: 50px !important;
    display: flex !important;
    align-items: center !important;
    justify-content: center !important;
    gap: 15px !important;
  `);

  const timerLabel = document.createElement('div');
  timerLabel.setAttribute('style', `
    font-size: 14px !important;
    font-weight: 600 !important;
    color: #c99858 !important;
    letter-spacing: 0.5px !important;
    text-transform: uppercase !important;
  `);
  timerLabel.textContent = 'TIME REMAINING:';
  timerContainer.appendChild(timerLabel);

  const timerDisplay = document.createElement('div');
  timerDisplay.setAttribute('style', `
    font-size: 32px !important;
    font-weight: 700 !important;
    color: #d4a855 !important;
    font-family: 'Monaco', 'Courier New', monospace !important;
    letter-spacing: 2px !important;
  `);
  timerDisplay.textContent = '00:00:00';
  timerContainer.appendChild(timerDisplay);
  card.appendChild(timerContainer);

  // Button container
  const buttonContainer = document.createElement('div');
  buttonContainer.setAttribute('style', `
    display: flex !important;
    gap: 15px !important;
    justify-content: center !important;
    width: 100% !important;
  `);

  // Back to Work button (closes page)
  const backToWorkButton = document.createElement('button');
  backToWorkButton.className = 'otos-button';
  backToWorkButton.setAttribute('style', `
    background-color: #a85c3a !important;
    color: #f5e6d3 !important;
    border: none !important;
    padding: 16px 40px !important;
    font-size: 16px !important;
    font-weight: 600 !important;
    border-radius: 10px !important;
    cursor: pointer !important;
    box-shadow: 0 4px 15px rgba(168, 92, 58, 0.3) !important;
    letter-spacing: 0.5px !important;
    flex: 1 !important;
  `);
  backToWorkButton.textContent = 'I\'m Back to Work';
  
  // Override button (stays on page for 10 mins)
  const overrideButton = document.createElement('button');
  overrideButton.className = 'otos-button';
  overrideButton.setAttribute('style', `
    background-color: #c99858 !important;
    color: #f5e6d3 !important;
    border: none !important;
    padding: 16px 40px !important;
    font-size: 16px !important;
    font-weight: 600 !important;
    border-radius: 10px !important;
    cursor: pointer !important;
    box-shadow: 0 4px 15px rgba(201, 152, 88, 0.3) !important;
    letter-spacing: 0.5px !important;
    flex: 1 !important;
  `);
  overrideButton.textContent = 'OVERRIDE 10 MINS';
  
  // Freeze scrolling on body and html
  document.body.style.overflow = 'hidden';
  document.documentElement.style.overflow = 'hidden';
  
  // Stop scroll events
  const stopScroll = (e) => {
    e.preventDefault();
    e.stopPropagation();
    return false;
  };
  document.addEventListener('wheel', stopScroll, { passive: false });
  document.addEventListener('touchmove', stopScroll, { passive: false });
  
  backToWorkButton.addEventListener('click', () => {
    console.log('OTOS: Back to Work clicked - closing tab');
    // Close the current tab
    chrome.runtime.sendMessage({ action: 'closeTab' });
  });
  
  overrideButton.addEventListener('click', () => {
    console.log('OTOS: Override clicked - allowing 10 minutes of scrolling');
    // Unfreeze scrolling
    document.body.style.overflow = 'auto';
    document.documentElement.style.overflow = 'auto';
    document.removeEventListener('wheel', stopScroll);
    document.removeEventListener('touchmove', stopScroll);
    overlay.remove();
    
    // Allow scrolling for 10 minutes (600 seconds)
    const overrideTimeMs = 10 * 60 * 1000;
    setTimeout(() => {
      console.log('OTOS: Override period ended - re-running blocker (no override option)');
      // Show blocker again without override option
      showBlockerOverlay(message, eventsArray, true);
    }, overrideTimeMs);
  });
  
  buttonContainer.appendChild(backToWorkButton);
  
  // Only add override button if noOverride is false
  if (!noOverride) {
    buttonContainer.appendChild(overrideButton);
  }
  
  card.appendChild(buttonContainer);
  overlay.appendChild(card);

  // Append to body
  if (document.body) {
    document.body.appendChild(overlay);
    console.log('OTOS: Overlay appended to document.body');
  } else {
    document.documentElement.appendChild(overlay);
    console.log('OTOS: Overlay appended to document.documentElement');
  }

  // Timer logic - calculate time until last event ends
  if (eventsArray && eventsArray.length > 0) {
    const updateTimer = () => {
      const now = new Date();
      
      // Find the last event's end time
      let latestEndTime = null;
      eventsArray.forEach(evt => {
        try {
          const endTime = new Date(evt.end?.dateTime || evt.end?.date);
          if (!latestEndTime || endTime > latestEndTime) {
            latestEndTime = endTime;
          }
        } catch (e) {
          console.error('Error parsing event end time:', e);
        }
      });

      if (latestEndTime) {
        const secondsRemaining = Math.max(0, Math.floor((latestEndTime - now) / 1000));
        const hours = Math.floor(secondsRemaining / 3600);
        const minutes = Math.floor((secondsRemaining % 3600) / 60);
        const seconds = secondsRemaining % 60;
        const timeStr = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

        if (secondsRemaining > 0) {
          timerDisplay.textContent = timeStr;
          timerDisplay.style.color = '#fbbf24';
        } else {
          timerDisplay.textContent = '✓';
          timerDisplay.style.color = '#a85c3a';
          timerDisplay.style.fontSize = '40px';
          clearInterval(timerInterval);
        }
      }
    };

    updateTimer(); // Initial update
    const timerInterval = setInterval(updateTimer, 1000);

    // Clear interval when overlay is removed
    const observer = new MutationObserver(() => {
      if (!document.getElementById('otos-blocker-overlay')) {
        clearInterval(timerInterval);
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true });
  }
  
  // Force a reflow to ensure it's visible
  overlay.offsetHeight;
  console.log('OTOS: Overlay created with modern design');
}

const API_URL_BASE = 'http://localhost:3002';

// Function to fetch calendar events
async function getCalendarEvents(token) {
  const timeMin = new Date();
  const timeZoneOffset = timeMin.getTimezoneOffset() * 60000;
  const today = new Date(timeMin - timeZoneOffset);
  today.setHours(0, 0, 0, 0);
  const isoTime = today.toISOString();

  const url =
    "https://www.googleapis.com/calendar/v3/calendars/primary/events" +
    `?timeMin=${encodeURIComponent(isoTime)}` +
    `&maxResults=10` +
    `&singleEvents=true` +
    `&orderBy=startTime`;

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!res.ok) {
    throw new Error(`Calendar API failed: ${res.status} ${res.statusText}`);
  }

  const data = await res.json();
  return data.items || [];
}

// Function to format event time
function formatEventTime(event) {
  if (event.start.dateTime) {
    // Has specific time
    const date = new Date(event.start.dateTime);
    return date.toLocaleTimeString('en-US', { 
      hour: 'numeric', 
      minute: '2-digit',
      hour12: true 
    });
  } else if (event.start.date) {
    // All-day event
    return 'All day';
  }
  return '';
}

// Function to display calendar events
async function displayCalendarEvents(token) {
  const calendarEventsDiv = document.getElementById('calendar-events');
  const eventsList = document.getElementById('events-list');
  const previewButton = document.getElementById('preview-button');
  const previewResult = document.getElementById('preview-result');
  
  if (!token) {
    calendarEventsDiv.style.display = 'none';
    return;
  }

  calendarEventsDiv.style.display = 'block';
  eventsList.innerHTML = '<div class="loading">Loading events...</div>';

  try {
    const events = await getCalendarEvents(token);
    
    if (events.length === 0) {
      eventsList.innerHTML = '<div class="no-events">No events scheduled for today.</div>';
      if (previewButton) previewButton.style.display = 'none';
      return;
    }

    // Render event items
    eventsList.innerHTML = events.map(event => {
      const eventName = event.summary || 'Untitled Event';
      const eventTime = formatEventTime(event);
      
      return `
        <div class="event-item">
          <div>${eventName}</div>
          ${eventTime ? `<div class="event-time">${eventTime}</div>` : ''}
        </div>
      `;
    }).join('');

    // Show preview button and wire up click handler to call server with full events
    if (previewButton) {
      previewButton.style.display = 'block';
      previewButton.onclick = async () => {
        previewResult.textContent = 'Generating...';
        try {
          // Build minimal events payload: summaries and start times
          const payloadEvents = events.map(ev => ({ summary: ev.summary || '', start: ev.start || {} }));
          const apiUrl = API_URL_BASE + '/api/get-reminder';
          const resp = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ calendar_events: payloadEvents })
          });
          if (!resp.ok) {
            previewResult.textContent = 'Server error: ' + resp.status;
            return;
          }
          const data = await resp.json();
          previewResult.textContent = data?.message || 'No message returned.';
        } catch (err) {
          console.error('Preview error:', err);
          previewResult.textContent = 'Error generating preview.';
        }
      };
    }
  } catch (err) {
    console.error('Failed to load calendar events:', err);
    eventsList.innerHTML = '<div class="no-events">Unable to load events.</div>';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const loginButton = document.getElementById('login-button');
  const logoutButton = document.getElementById('logout-button');
  const statusMessage = document.getElementById('status-message');

  // 1. ALWAYS save the API URL so the content_script can find it.
  chrome.storage.local.set({ 'api_url': API_URL_BASE + '/api/get-reminder' });

  // 2. Check login status to set the correct UI
  chrome.storage.local.get(['google_token'], (data) => {
    if (data.google_token) {
      // User is LOGGED IN
      const savedUrl = API_URL_BASE + '/api/get-reminder';
      statusMessage.innerHTML = `Connected!<br><small style="color: #aaa;">API: ${savedUrl}</small>`;
      loginButton.style.display = 'none';
      logoutButton.style.display = 'block';
      // Load and display calendar events
      displayCalendarEvents(data.google_token);
    } else {
      // User is LOGGED OUT
      statusMessage.textContent = 'Please connect.';
      loginButton.style.display = 'block';
      logoutButton.style.display = 'none';
      document.getElementById('calendar-events').style.display = 'none';
    }
  });

  // 3. Login Button Logic
  loginButton.addEventListener('click', () => {
    chrome.identity.getAuthToken({ interactive: true }, (token) => {
      if (chrome.runtime.lastError || !token) {
        statusMessage.textContent = 'Login failed. Please try again.';
        return;
      }
      chrome.storage.local.set({ 'google_token': token }, () => {
        const savedUrl = API_URL_BASE + '/api/get-reminder';
        statusMessage.innerHTML = `Connected!<br><small style="color: #aaa;">API: ${savedUrl}</small>`;
        loginButton.style.display = 'none';
        logoutButton.style.display = 'block';
        // Load and display calendar events after login
        displayCalendarEvents(token);
      });
    });
  });

  // 4. Logout Button Logic
  logoutButton.addEventListener('click', () => {
    chrome.storage.local.get(['google_token'], (data) => {
      if (data.google_token) {
        // Revoke the token from Google's cache
        chrome.identity.removeCachedAuthToken({ 'token': data.google_token });
        // Remove from our storage
        chrome.storage.local.remove('google_token', () => {
          statusMessage.textContent = 'Logged out. Please connect.';
          loginButton.style.display = 'block';
          logoutButton.style.display = 'none';
          document.getElementById('calendar-events').style.display = 'none';
        });
      }
    });
  });
});

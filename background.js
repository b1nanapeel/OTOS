// OTOS Background Service Worker

// Listen for messages from content script
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'closeTab') {
    console.log('OTOS: Closing tab', sender.tab.id);
    // Close the tab that sent the message
    chrome.tabs.remove(sender.tab.id, () => {
      console.log('OTOS: Tab closed');
    });
  }
});

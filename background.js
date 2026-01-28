const WIDTH_RATIO = 0.5;
const HEIGHT_RATIO = 0.8;
const MIN_WIDTH = 720;
const MIN_HEIGHT = 600;

function getDisplayForPoint(displays, x, y) {
  for (const display of displays) {
    const bounds = display.workArea || display.bounds;
    if (
      x >= bounds.left &&
      x <= bounds.left + bounds.width &&
      y >= bounds.top &&
      y <= bounds.top + bounds.height
    ) {
      return display;
    }
  }
  return displays[0];
}

function getInfoAsync() {
  return new Promise((resolve) => {
    chrome.system.display.getInfo((info) => resolve(info || []));
  });
}

function getCurrentWindowAsync() {
  return new Promise((resolve) => {
    chrome.windows.getCurrent((win) => resolve(win));
  });
}

chrome.action.onClicked.addListener(async () => {
  const [currentWindow, displays] = await Promise.all([
    getCurrentWindowAsync(),
    getInfoAsync()
  ]);

  const fallbackDisplay = displays[0] || {
    workArea: { left: 0, top: 0, width: 1200, height: 800 }
  };

  const currentLeft = currentWindow?.left ?? fallbackDisplay.workArea.left;
  const currentTop = currentWindow?.top ?? fallbackDisplay.workArea.top;

  const display = displays.length
    ? getDisplayForPoint(displays, currentLeft, currentTop)
    : fallbackDisplay;

  const workArea = display.workArea || display.bounds;
  const width = Math.min(
    Math.max(Math.round(workArea.width * WIDTH_RATIO), MIN_WIDTH),
    workArea.width
  );
  const height = Math.min(
    Math.max(Math.round(workArea.height * HEIGHT_RATIO), MIN_HEIGHT),
    workArea.height
  );

  const left = Math.round(workArea.left + (workArea.width - width) / 2);
  const top = Math.round(workArea.top + (workArea.height - height) / 2);

  chrome.windows.create({
    url: chrome.runtime.getURL("popup.html"),
    type: "popup",
    width,
    height,
    left,
    top,
    focused: true
  });
});

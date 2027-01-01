const button = document.getElementById("installApp");
const help = document.getElementById("installHelp");
const standalone = matchMedia("(display-mode: standalone)");
const isAndroid = /Android/i.test(navigator.userAgent);
const isIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
let pending;
let installed = false;

function showHelp(message = "") {
  help.textContent = message;
  help.hidden = !message;
  button.setAttribute("aria-expanded", String(Boolean(message)));
}

function updateButton() {
  const canShow = isSecureContext && (isAndroid || isIOS || pending);
  button.hidden = !canShow || installed || standalone.matches || Boolean(navigator.standalone);
  if (button.hidden) showHelp();
}

window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  pending = event;
  updateButton();
});
window.addEventListener("appinstalled", () => {
  installed = true;
  pending = undefined;
  updateButton();
});
standalone.addEventListener?.("change", updateButton);

button.addEventListener("click", async () => {
  const prompt = pending;
  if (prompt) {
    pending = undefined;
    button.disabled = true;
    try {
      await prompt.prompt();
      if ((await prompt.userChoice).outcome === "accepted") {
        installed = true;
        updateButton();
        return;
      }
    } catch {
      // The browser menu can still be used if the install prompt is unavailable.
    } finally {
      button.disabled = false;
    }
  }

  showHelp(isIOS
    ? "Chrome 주소창의 공유 버튼을 누른 다음 ‘홈 화면에 추가’를 선택해 주세요."
    : "Chrome 메뉴(⋮)에서 ‘홈 화면에 추가’ 또는 ‘설치 및 바로가기 만들기’를 누른 다음 ‘설치’를 선택해 주세요.");
});

if ("serviceWorker" in navigator && isSecureContext) {
  navigator.serviceWorker.register("./sw.js").catch(error => console.warn("Studio service worker registration failed.", error));
}
updateButton();

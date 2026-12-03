// Готовое публичное содержание не заменяется приложением редактора.
import "./fonts.css";
import "./styles.css";
import "./styleAnalysis.css";
import "./widgetChrome.css";
import "./newsCompact.css";
import "./zonesProfile.css";
import { openWidgetDialog } from "./widgetModes";
import { enhancePublicPage } from "./publicPage";
import { mountWidgetChrome } from "./widgetChrome";
import { mountZonesProfile } from "./zonesProfile";

import { clientWidgets } from "./clientWidgetRegistry";

// Общий каркас виджетов: переключатель профиля в заголовке (стандарт «Вх²»).
mountWidgetChrome();
// «Профили площадей»: полный вид по требованию и калькулятор площадей.
mountZonesProfile();
for(const button of document.querySelectorAll<HTMLButtonElement>("[data-ncw-dialog]"))button.hidden=false;
document.addEventListener("click",event=>{
  const button=event.target instanceof Element?event.target.closest<HTMLButtonElement>("[data-ncw-dialog]"):null;
  const content=button?.closest("details")?.querySelector(".ncw-content");
  if(button&&content)openWidgetDialog(content.outerHTML,"Текст новости",button);
});

if (clientWidgets.size) {
  void import("./clientWidgets").then(({ observeWidgets }) => observeWidgets(document.body, clientWidgets));
}

if (document.querySelector("[data-public-page]")) {
  enhancePublicPage();
} else {
  import("./appMount").catch(() => {
    const message = document.createElement("p");
    message.className = "notice";
    message.textContent = "Не удалось загрузить приложение. Обновите страницу, чтобы повторить.";
    document.getElementById("root")?.append(message);
  });
}

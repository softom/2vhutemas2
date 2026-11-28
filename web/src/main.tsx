// Готовое публичное содержание не заменяется приложением редактора.
import "./fonts.css";
import "./styles.css";
import "./styleAnalysis.css";
import "./widgetChrome.css";
import { enhancePublicPage } from "./publicPage";
import { mountWidgetChrome } from "./widgetChrome";

import { clientWidgets } from "./clientWidgetRegistry";

// Общий каркас виджетов: переключатель профиля в заголовке (стандарт «Вх²»).
mountWidgetChrome();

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

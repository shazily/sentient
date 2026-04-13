import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App";
import "./styles.css";

const uiBuild = __SENTIENT_UI_BUILD__;
if (import.meta.env.DEV || uiBuild) {
  console.info("[SENTIENT MVP UI]", import.meta.env.DEV ? "dev" : `build ${uiBuild}`);
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);

import "./styles.css";
import { App } from "./ui/App";

const root = document.querySelector("#app");
if (!(root instanceof HTMLElement)) {
  throw new Error("Missing #app root");
}

const app = new App(root);
void app.start();

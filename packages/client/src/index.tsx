/* @refresh reload */
import { render } from "solid-js/web";
import { App } from "./App";
import { armMusic } from "./audio/music";
import { armAudio } from "./audio/sound";
import "./styles/tokens.css";
import "./styles/global.css";

const root = document.getElementById("root");
if (!root) throw new Error("#root not found");

// Browsers block audio until a user gesture. Arm both audio paths on the first
// interaction; `armMusic` respects the saved on/off preference and both are
// idempotent, so the listeners can stay attached.
const arm = () => {
  armMusic();
  armAudio();
};
window.addEventListener("pointerdown", arm);
window.addEventListener("keydown", arm);

render(() => <App />, root);

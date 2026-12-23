import "./app.css";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { mount } from "svelte";
import App from "./App.svelte";

mount(App, { target: document.getElementById("app")! });

// The window stays hidden until the page has a first frame to show.
if (isTauri()) setTimeout(() => invoke("painted"));

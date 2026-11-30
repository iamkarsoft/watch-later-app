import { execFile } from "node:child_process";
import { URLSearchParams } from "node:url";
import { promisify } from "node:util";

import { closeMainWindow, showHUD, type LaunchProps } from "@raycast/api";

const execFileAsync = promisify(execFile);

// Bundle id of the Electron Watch Later app — targeting it directly is
// more reliable than URL-scheme resolution alone, which is why it's tried
// first with a scheme-handler fallback below.
const WATCH_LATER_BUNDLE_ID = "local.watchlater.app";

interface Arguments {
  text: string;
}

function parseInput(input: string): { url: string; tags: string[]; collections: string[] } {
  const tags: string[] = [];
  const collections: string[] = [];
  let url = "";

  for (const token of input.trim().split(/\s+/).filter(Boolean)) {
    if (token.startsWith("#") && token.length > 1) {
      tags.push(token.slice(1));
    } else if (token.startsWith("~") && token.length > 1) {
      collections.push(token.slice(1));
    } else if (!url && (token.includes("://") || token.includes("."))) {
      url = token;
    }
  }

  return { url, tags, collections };
}

async function openInWatchLater(link: string): Promise<boolean> {
  try {
    await execFileAsync("open", ["-b", WATCH_LATER_BUNDLE_ID, link]);
    return true;
  } catch {
    try {
      await execFileAsync("open", [link]);
      return true;
    } catch {
      return false;
    }
  }
}

export default async function Command(props: LaunchProps<{ arguments: Arguments }>) {
  await closeMainWindow();

  const { url, tags, collections } = parseInput(props.arguments.text ?? "");
  if (!url) {
    await showHUD("No link found");
    return;
  }

  const params = new URLSearchParams({ url });
  if (tags.length > 0) params.set("tags", tags.join(","));
  if (collections.length > 0) params.set("collections", collections.join(","));

  const ok = await openInWatchLater(`watchlater://add?${params.toString()}`);
  await showHUD(ok ? "Added to Watch Later" : "Couldn't reach Watch Later — is it installed?");
}

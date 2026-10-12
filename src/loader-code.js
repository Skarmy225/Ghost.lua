const PLAYER_LOADER_URL = "https://web-eight-mu-4k76n8qoag.vercel.app/api/loader";

export function playerLoaderCode(loadstring) {
  const key = String(loadstring || "").match(/\bscript_key\s*=\s*["']([A-Za-z0-9-]+)["']/)?.[1];
  if (!key) throw new Error("The panel did not return a valid script key.");
  return `script_key="${key}"; loadstring(game:HttpGet("${PLAYER_LOADER_URL}", true))()`;
}

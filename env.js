/**
 * env.js — values a deployment provides. This committed copy holds no secrets.
 *
 * A deploy build rewrites it from environment variables (`node tools/writeEnv.js`,
 * e.g. Netlify with CARTO_KEY set), so a key never has to be committed. Opened
 * from the repository, the CARTO key can be pasted in Settings → CARTO key instead.
 */
window.NNAC_CARTO_KEY = window.NNAC_CARTO_KEY || "";

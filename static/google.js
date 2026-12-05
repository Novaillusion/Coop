// Google sign-in (Google Identity Services) and the Google Drive file picker.
// Used only when config.js sets KANBAN_STORAGE = 'sheets'.
//
// Scope: drive.file — the app can only open files it created or that the
// person picked in the Google Picker. It cannot see the rest of their Drive.
const gauth = (() => {
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  const TOKEN_KEY = 'kanban-google-token';
  const cfg = window.GOOGLE_CONFIG || {};

  let tokenClient = null;
  let token = null;
  let expiresAt = 0;
  let readyPromise = null;

  // A token lasts about an hour; keep it for this tab so a reload doesn't
  // force another sign-in.
  try {
    const saved = JSON.parse(sessionStorage.getItem(TOKEN_KEY));
    if (saved && saved.expiresAt > Date.now() + 60_000) ({ token, expiresAt } = saved);
  } catch { /* no saved token */ }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`Không tải được ${src}. Kiểm tra kết nối mạng.`));
      document.head.append(s);
    });
  }

  function ready() {
    if (!readyPromise) {
      readyPromise = Promise.all([
        loadScript('https://accounts.google.com/gsi/client'),
        loadScript('https://apis.google.com/js/api.js').then(
          () => new Promise((resolve) => window.gapi.load('picker', resolve)),
        ),
      ]).then(() => {
        tokenClient = window.google.accounts.oauth2.initTokenClient({
          client_id: cfg.clientId,
          scope: SCOPE,
          callback: () => {},
        });
      });
      readyPromise.catch(() => (readyPromise = null));
    }
    return readyPromise;
  }

  // Must be called from a click (it opens a Google popup).
  async function signIn() {
    await ready();
    return new Promise((resolve, reject) => {
      tokenClient.callback = (resp) => {
        if (resp.error) return reject(new Error(`Đăng nhập không thành công: ${resp.error}`));
        token = resp.access_token;
        expiresAt = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
        try { sessionStorage.setItem(TOKEN_KEY, JSON.stringify({ token, expiresAt })); } catch { /* ignore */ }
        resolve();
      };
      tokenClient.error_callback = (err) =>
        reject(new Error(err?.type === 'popup_closed' ? 'Bạn đã đóng cửa sổ đăng nhập' : 'Không mở được cửa sổ đăng nhập (trình duyệt có chặn popup không?)'));
      tokenClient.requestAccessToken({ prompt: '' });
    });
  }

  function signOut() {
    if (token && window.google?.accounts?.oauth2) window.google.accounts.oauth2.revoke(token, () => {});
    forget();
  }

  function forget() {
    token = null;
    expiresAt = 0;
    try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ }
  }

  const getToken = () => (token && Date.now() < expiresAt - 30_000 ? token : null);

  // Opens the Google Drive picker. kind: 'sheet' (pick the data file) or
  // 'any' (attach files). fileId: show only that file (for invite links).
  // Resolves to [{ id, name, url, mimeType }], empty if cancelled.
  async function pick({ kind = 'any', fileId = null } = {}) {
    await ready();
    if (!getToken()) throw Object.assign(new Error('Phiên đăng nhập Google đã hết hạn. Vui lòng đăng nhập lại.'), { code: 'auth' });
    const P = window.google.picker;
    const views = [];
    const make = () => {
      const v = kind === 'sheet' ? new P.DocsView(P.ViewId.SPREADSHEETS) : new P.DocsView();
      return v.setMode(P.DocsViewMode.LIST);
    };
    if (fileId) {
      views.push(make().setFileIds(fileId));
    } else {
      views.push(make().setOwnedByMe(true));
      views.push(make().setOwnedByMe(false));
      views.push(make().setEnableDrives(true));
      if (kind === 'any') views.forEach((v) => v.setIncludeFolders(true).setSelectFolderEnabled(true));
    }

    return new Promise((resolve) => {
      const builder = new P.PickerBuilder()
        .setOAuthToken(getToken())
        .setDeveloperKey(cfg.apiKey)
        .setAppId(String(cfg.appId))
        .setLocale('vi')
        .enableFeature(P.Feature.SUPPORT_DRIVES)
        .setTitle(kind === 'sheet' ? 'Chọn file dữ liệu Kanban (Google Sheets)' : 'Chọn file để đính kèm')
        .setCallback((data) => {
          if (data.action === P.Action.PICKED) {
            resolve(data.docs.map((d) => ({ id: d.id, name: d.name, url: d.url, mimeType: d.mimeType })));
          } else if (data.action === P.Action.CANCEL) {
            resolve([]);
          }
        });
      if (kind === 'any') builder.enableFeature(P.Feature.MULTISELECT_ENABLED);
      views.forEach((v) => builder.addView(v));
      builder.build().setVisible(true);
    });
  }

  return {
    configured: Boolean(cfg.clientId && cfg.apiKey && cfg.appId),
    ready,
    signIn,
    signOut,
    forget,
    getToken,
    pick,
  };
})();

/**
 * Google Apps Script: Extensions → Apps Script on the SAME spreadsheet as "Form responses".
 * Deploy → New deployment → Type: Web app
 *   Execute as: Me
 *   Who has access: Anyone (or your org)
 * Copy the Web app URL into ACCESS_REQUEST_SHEET_WEBHOOK_URL on the API.
 *
 * Optional: Script Properties key ACCESS_REQUEST_SECRET = same value as ACCESS_REQUEST_SHEET_WEBHOOK_SECRET on the API.
 *
 * IMPORTANT: In doPost, `e.headers` keys are LOWERCASE. Compare using lowercase (see below).
 *
 * Row order matches typical Google Form export headers:
 *   Timestamp | Email | First | Last | Organization | How did you hear | How would you like to use | Anything else | Request id
 */
function doPost(e) {
  const secret = PropertiesService.getScriptProperties().getProperty("ACCESS_REQUEST_SECRET") || "";
  const headers = (e && e.headers) || {};
  const hdr =
    headers["x-sentient-webhook-secret"] ||
    headers["X-Sentient-Webhook-Secret"] ||
    "";
  if (secret && hdr !== secret) {
    return jsonOut({ ok: false, error: "unauthorized" });
  }
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || "{}");
  } catch (err) {
    return jsonOut({ ok: false, error: "invalid json" });
  }
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  sh.appendRow([
    body.submitted_at || new Date().toISOString(),
    body.email || "",
    body.first_name || "",
    body.last_name || "",
    body.organization || "",
    body.hear_about_us || "",
    body.use_case || "",
    body.message || "",
    body.request_id || "",
  ]);
  return jsonOut({ ok: true });
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

const DEFAULT_APP_ORIGIN = "http://127.0.0.1:5500";
const GOOGLE_OAUTH_CLIENT_ID = "983238105938-e300tikb2smegq24cfr61obi11oehss3.apps.googleusercontent.com";
const SESSION_DAYS = 30;
const FREE_TRIAL_DAYS = 7;
const PASSWORD_HASH_ROUNDS = 100000;
const EMAIL_VERIFICATION_TTL_MS = 10 * 60 * 1000;
const EMAIL_VERIFICATION_RESEND_MS = 60 * 1000;
const EMAIL_VERIFICATION_WINDOW_MS = 60 * 60 * 1000;
const EMAIL_VERIFICATION_MAX_SENDS = 5;
const EMAIL_VERIFICATION_MAX_ATTEMPTS = 5;
const MAX_DOCUMENT_UPLOAD_BYTES = 5 * 1024 * 1024;
const TENANT_PORTAL_LINK_DAYS = 90;
const USER_HEADERS = [
  "id", "createdAt", "owner", "business", "email",
  "passwordSalt", "passwordHash", "googleSub",
  "subscriptionStatus", "plan", "billingInterval", "amount", "spreadsheetId",
  "trialEndsAt", "subscriptionEndsAt", "accountType"
];
const SESSION_HEADERS = ["tokenHash", "accountId", "expiresAt", "createdAt"];
const PAYSTACK_TRANSACTION_HEADERS = [
  "reference", "accountId", "plan", "billingInterval", "amountKobo",
  "currency", "status", "createdAt", "paidAt"
];
const TENANT_PAYSTACK_TRANSACTION_HEADERS = [
  "reference", "accountId", "tenantEmail", "tenantName", "property",
  "dueDate", "amountKobo", "status", "createdAt", "paidAt"
];
const RENT_TRANSFER_REVIEW_HEADERS = [
  "reviewId", "tenantEmail", "tenantName", "property", "dueDate", "amount",
  "transferDate", "bankReference", "receiptFileUrl", "status", "submittedAt",
  "reviewedAt", "reviewNote"
];
const PLAN_NAMES = {
  starter: "Starter",
  growth: "Growth",
  portfolio: "Portfolio"
};
const DEFAULT_PLAN_LIMITS = {
  starter: {
    landlord: { properties: 3, units: 120 },
    property_agent: { properties: 3, units: 120 },
    real_estate_agent: { listings: 25, leads: 100 }
  },
  growth: {
    landlord: { properties: 30, units: null },
    property_agent: { properties: 30, units: null },
    real_estate_agent: { listings: 100, leads: 500 }
  },
  portfolio: {
    landlord: { properties: 100, units: null },
    property_agent: { properties: 100, units: null },
    real_estate_agent: { listings: null, leads: null }
  }
};

function scriptProperties_() {
  return PropertiesService.getScriptProperties();
}

function configuredOrigins_() {
  const properties = scriptProperties_();
  const configured = [];
  const multipleOrigins = String(properties.getProperty("KEYFLOW_APP_ORIGINS") || "").trim();
  if (multipleOrigins) configured.push.apply(configured, multipleOrigins.split(/[,\r\n]+/));
  const singleOrigin = String(properties.getProperty("KEYFLOW_APP_ORIGIN") || "").trim();
  if (singleOrigin) configured.push(singleOrigin);
  if (!configured.length) configured.push(DEFAULT_APP_ORIGIN);

  const origins = [];
  configured.forEach(function(value) {
    const origin = String(value || "").trim();
    if (!origin) return;
    if (!/^https?:\/\/[^/?#]+$/.test(origin)) {
      throw new Error("The Apps Script app-origin settings must contain origins only, such as https://example.com.");
    }
    if (origins.indexOf(origin) === -1) origins.push(origin);
  });
  return origins;
}

function configuredAdminEmail_() {
  const email = String(scriptProperties_().getProperty("KEYFLOW_ADMIN_EMAIL") || "").trim().toLowerCase();
  if (email && !isValidEmail_(email)) throw new Error("KEYFLOW_ADMIN_EMAIL is not a valid email address.");
  return email;
}

function configuredPrice_(properties, key) {
  const configured = properties.getProperty(key);
  if (configured === null || configured === "") {
    throw new Error("Set " + key + " in Apps Script Script Properties.");
  }
  const amount = Number(configured);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error(key + " must be a positive whole number in naira.");
  }
  return amount;
}

function configuredDiscountPercent_(properties, key) {
  const configured = properties.getProperty(key);
  if (configured === null || String(configured).trim() === "") return 0;
  const percent = Number(configured);
  if (!Number.isFinite(percent) || percent < 0 || percent >= 100 ||
      Math.abs(percent * 100 - Math.round(percent * 100)) > 0.000001) {
    throw new Error(key + " must be a percentage from 0 up to 99.99, with at most two decimal places.");
  }
  return percent;
}

function discountedPlanAmountKobo_(priceNaira, discountPercent, key) {
  const baseAmountKobo = priceNaira * 100;
  if (!Number.isSafeInteger(baseAmountKobo)) {
    throw new Error("The configured plan price is too large for Paystack.");
  }
  const amountKobo = Math.round(baseAmountKobo * (100 - discountPercent) / 100);
  if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
    throw new Error(key + " produces an invalid Paystack amount.");
  }
  return amountKobo;
}

function configuredPlanLimit_(properties, key, defaultValue) {
  const configured = properties.getProperty(key);
  if (configured === null || String(configured).trim() === "") return defaultValue;
  if (String(configured).trim().toLowerCase() === "unlimited") return null;
  const limit = Number(configured);
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new Error(key + " must be a non-negative whole number or unlimited.");
  }
  return limit;
}

function configuredPlanLimits_(properties, planKey) {
  const defaults = DEFAULT_PLAN_LIMITS[planKey];
  if (!defaults) throw new Error("The selected plan is not configured.");
  const limits = {};
  Object.keys(defaults).forEach(function(accountType) {
    limits[accountType] = {};
    Object.keys(defaults[accountType]).forEach(function(metric) {
      const propertyKey = "KEYFLOW_PLAN_" + planKey.toUpperCase() + "_" +
        accountType.toUpperCase() + "_" + metric.toUpperCase();
      limits[accountType][metric] = metric === "properties"
        ? defaults[accountType][metric]
        : configuredPlanLimit_(properties, propertyKey, defaults[accountType][metric]);
    });
  });
  return limits;
}

function configuredPlans_() {
  const properties = scriptProperties_();
  const plans = {};
  Object.keys(PLAN_NAMES).forEach(function(key) {
    const prefix = "KEYFLOW_PLAN_" + key.toUpperCase() + "_";
    const monthlyPrice = configuredPrice_(properties, prefix + "MONTHLY_PRICE");
    const yearlyPrice = configuredPrice_(properties, prefix + "YEARLY_PRICE");
    const monthlyDiscountPercent = configuredDiscountPercent_(
      properties, prefix + "MONTHLY_DISCOUNT_PERCENT"
    );
    const yearlyDiscountPercent = configuredDiscountPercent_(
      properties, prefix + "YEARLY_DISCOUNT_PERCENT"
    );
    plans[key] = {
      name: PLAN_NAMES[key],
      monthlyPrice: monthlyPrice,
      yearlyPrice: yearlyPrice,
      monthlyDiscountPercent: monthlyDiscountPercent,
      yearlyDiscountPercent: yearlyDiscountPercent,
      monthlyAmountKobo: discountedPlanAmountKobo_(
        monthlyPrice, monthlyDiscountPercent, prefix + "MONTHLY_DISCOUNT_PERCENT"
      ),
      yearlyAmountKobo: discountedPlanAmountKobo_(
        yearlyPrice, yearlyDiscountPercent, prefix + "YEARLY_DISCOUNT_PERCENT"
      ),
      limits: configuredPlanLimits_(properties, key)
    };
  });
  return plans;
}

function configuredPaystackSecret_() {
  const secret = String(scriptProperties_().getProperty("PAYSTACK_SECRET_KEY") || "").trim();
  if (!secret) throw new Error("Set PAYSTACK_SECRET_KEY in Apps Script Script Properties.");
  if (!/^sk_(test|live)_/.test(secret)) {
    throw new Error("PAYSTACK_SECRET_KEY must be a Paystack secret key beginning with sk_test_ or sk_live_.");
  }
  return secret;
}

function accountPaystackSecretPropertyKey_(accountId) {
  const normalizedId = String(accountId || "").trim();
  if (!/^[a-f0-9-]{36}$/i.test(normalizedId)) {
    throw new Error("The account could not be matched to a Paystack connection.");
  }
  return "KEYFLOW_PAYSTACK_SECRET_" + normalizedId.replace(/-/g, "").toUpperCase();
}

function accountPaystackSecretStatus_(accountId) {
  const secret = scriptProperties_().getProperty(accountPaystackSecretPropertyKey_(accountId));
  return {
    connected: Boolean(secret),
    last4: secret ? secret.slice(-4) : ""
  };
}

function configuredAccountPaystackSecret_(accountId) {
  const secret = scriptProperties_().getProperty(accountPaystackSecretPropertyKey_(accountId));
  if (!secret) throw new Error("The landlord has not connected a Paystack secret key yet.");
  return secret;
}

function loadPaystackSecretStatus_(data) {
  const session = verifySession_(data);
  if (session.user.accountType !== "landlord") {
    throw new Error("Paystack rent payments can only be configured in a Landlord workspace.");
  }
  return { ok: true, status: accountPaystackSecretStatus_(session.user.id) };
}

function loadPaystackWebhookUrl_(data) {
  const session = verifySession_(data);
  if (session.user.accountType !== "landlord") {
    throw new Error("The rent payment webhook is only available in a Landlord workspace.");
  }
  configuredAccountPaystackSecret_(session.user.id);
  const serviceUrl = ScriptApp.getService().getUrl();
  if (!serviceUrl) throw new Error("Deploy this Apps Script as a web app before configuring its Paystack webhook.");
  return {
    ok: true,
    webhookUrl: serviceUrl + "?clastenRentAccount=" + encodeURIComponent(session.user.id) +
      "&clastenRentWebhook=" + encodeURIComponent(tenantRentWebhookToken_(session.user.id))
  };
}

function savePaystackSecret_(data) {
  const session = verifySession_(data);
  requireWorkspaceWriteAccess_(session);
  if (session.user.accountType !== "landlord") {
    throw new Error("Paystack rent payments can only be configured in a Landlord workspace.");
  }
  const secret = String(data.secretKey || "").trim();
  if (secret.length > 200 || !/^sk_(test|live)_[A-Za-z0-9_-]{4,}$/.test(secret)) {
    throw new Error("Enter a valid Paystack secret key beginning with sk_test_ or sk_live_.");
  }

  paystackApiRequestWithSecret_(secret, "/balance", "get", null);
  scriptProperties_().setProperty(accountPaystackSecretPropertyKey_(session.user.id), secret);
  return { ok: true, status: accountPaystackSecretStatus_(session.user.id) };
}

function publicConfig_() {
  return { ok: true, plans: configuredPlans_() };
}

function doGet() {
  return ContentService.createTextOutput("Clasten Homes authentication endpoint is ready.");
}

function doPost(e) {
  const data = e && e.parameter ? e.parameter : {};
  if (data.clastenRentWebhook && data.clastenRentAccount) {
    const result = handleTenantRentPaystackWebhook_(
      e, String(data.clastenRentAccount), String(data.clastenRentWebhook)
    );
    return ContentService.createTextOutput(JSON.stringify(result))
      .setMimeType(ContentService.MimeType.JSON);
  }
  const nonce = data.nonce || "";
  let responseOrigin = DEFAULT_APP_ORIGIN;
  try {
    const origins = configuredOrigins_();
    const requestOrigin = String(data.origin || "").trim();
    if (origins.indexOf(requestOrigin) === -1) throw new Error("Request origin is not allowed.");
    responseOrigin = requestOrigin;
    const result = routeRequest_(data);
    return bridgeResponse_(nonce, result, responseOrigin);
  } catch (error) {
    return bridgeResponse_(nonce, { ok: false, error: error.message || "Request could not be completed." }, responseOrigin);
  }
}

function routeRequest_(data) {
  switch (data.action) {
    case "inquiry":
      return saveInquiry_(data);
    case "signup":
      return beginPasswordSignupVerification_(data);
    case "verifyEmailCode":
      return verifySignupEmail_(data);
    case "signin":
      return signInWithPassword_(data);
    case "googleAuth":
      return signInWithGoogle_(data);
    case "initializePaystackPayment":
      return initializePaystackPayment_(data);
    case "verifyPaystackPayment":
      return verifyPaystackPayment_(data);
    case "initializeTenantRentPayment":
      return initializeTenantRentPayment_(data);
    case "verifyTenantRentPayment":
      return verifyTenantRentPayment_(data);
    case "loadPaystackSecretStatus":
      return loadPaystackSecretStatus_(data);
    case "loadPaystackWebhookUrl":
      return loadPaystackWebhookUrl_(data);
    case "savePaystackSecret":
      return savePaystackSecret_(data);
    case "loadWorkspace":
      return loadWorkspace_(data);
    case "saveLandlordBankTransferDetails":
      return saveLandlordBankTransferDetails_(data);
    case "uploadDocument":
      return uploadWorkspaceDocument_(data);
    case "uploadPropertyImage":
      return uploadPropertyImage_(data);
    case "sendTenantReminder":
      return sendTenantReminder_(data);
    case "createTenantPortalLink":
      return createTenantPortalLink_(data);
    case "emailTenantPortalLink":
      return emailTenantPortalLink_(data);
    case "revokeTenantPortalLink":
      return revokeTenantPortalLink_(data);
    case "loadTenantPortal":
      return loadTenantPortal_(data);
    case "submitTenantBankTransfer":
      return submitTenantBankTransfer_(data);
    case "reviewTenantBankTransfer":
      return reviewTenantBankTransfer_(data);
    case "loadTenantMaintenance":
      return loadTenantMaintenance_(data);
    case "loadMaintenanceNotifications":
      return loadMaintenanceNotifications_(data);
    case "updateTenantPortalProfile":
      return updateTenantPortalProfile_(data);
    case "submitTenantMaintenance":
      return submitTenantMaintenance_(data);
    case "saveWorkspace":
      return saveWorkspace_(data);
    case "verifySession":
      return verifySession_(data);
    case "deleteAccount":
      return deleteAccount_(data);
    case "publicConfig":
      return publicConfig_();
    default:
      throw new Error("Unsupported request.");
  }
}

function tenantRentWebhookPropertyKey_(accountId) {
  const normalizedId = String(accountId || "").trim();
  if (!/^[a-f0-9-]{36}$/i.test(normalizedId)) {
    throw new Error("The landlord account could not be matched to a webhook.");
  }
  return "CLASTEN_TENANT_RENT_WEBHOOK_TOKEN_" +
    normalizedId.replace(/-/g, "").toUpperCase();
}

function tenantRentWebhookToken_(accountId) {
  const properties = scriptProperties_();
  const propertyKey = tenantRentWebhookPropertyKey_(accountId);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    let token = properties.getProperty(propertyKey);
    if (!token) {
      token = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
      properties.setProperty(propertyKey, token);
    }
    return token;
  } finally {
    lock.releaseLock();
  }
}

function secretEquals_(actual, expected) {
  if (actual.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < actual.length; index++) {
    difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

function handleTenantRentPaystackWebhook_(event, accountId, token) {
  if (!secretEquals_(token, tenantRentWebhookToken_(accountId))) {
    throw new Error("Webhook authorization failed.");
  }
  let payload;
  try {
    payload = JSON.parse(String(event && event.postData && event.postData.contents || ""));
  } catch (_) {
    throw new Error("Webhook payload is invalid.");
  }
  if (String(payload.event || "") !== "charge.success") {
    return { ok: true, ignored: true };
  }
  const reference = String(payload.data && payload.data.reference || "").trim();
  if (!/^clasten-rent-[A-Za-z0-9_-]{10,100}$/.test(reference)) {
    return { ok: true, ignored: true };
  }
  const transaction = tenantPaystackTransactionByReference_(reference);
  if (!transaction || String(transaction.row[1] || "") !== accountId) {
    return { ok: true, ignored: true };
  }
  verifyTenantRentPaymentForAccount_(
    String(transaction.row[1] || ""),
    String(transaction.row[2] || "").trim().toLowerCase(),
    reference
  );
  return { ok: true, received: true };
}

function bridgeResponse_(nonce, result, origin) {
  const message = JSON.stringify(Object.assign({ nonce: nonce }, result))
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  const targetOrigin = JSON.stringify(origin);
  const html = "<!doctype html><meta charset=\"utf-8\"><script>window.top.postMessage(" +
    message + "," + targetOrigin + ");</script>";
  return HtmlService.createHtmlOutput(html)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function spreadsheet_() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error("Bind this Apps Script project to a Google Sheet first.");
  return spreadsheet;
}

function sheetWithHeaders_(name, headers) {
  const spreadsheet = spreadsheet_();
  const sheet = spreadsheet.getSheetByName(name) || spreadsheet.insertSheet(name);
  if (sheet.getLastRow() === 0) sheet.appendRow(headers);
  return sheet;
}

function usersSheet_() {
  const sheet = sheetWithHeaders_("Users", USER_HEADERS);
  if (sheet.getRange(1, 13).getValue() !== "spreadsheetId") {
    sheet.getRange(1, 13).setValue("spreadsheetId");
  }
  if (sheet.getRange(1, 14).getValue() !== "trialEndsAt") {
    sheet.getRange(1, 14).setValue("trialEndsAt");
  }
  if (sheet.getRange(1, 15).getValue() !== "subscriptionEndsAt") {
    sheet.getRange(1, 15).setValue("subscriptionEndsAt");
  }
  if (sheet.getRange(1, 16).getValue() !== "accountType") {
    sheet.getRange(1, 16).setValue("accountType");
  }
  return sheet;
}

function sessionsSheet_() {
  return sheetWithHeaders_("Sessions", SESSION_HEADERS);
}

function paystackTransactionsSheet_() {
  return sheetWithHeaders_("PaystackTransactions", PAYSTACK_TRANSACTION_HEADERS);
}

function tenantPaystackTransactionsSheet_() {
  return sheetWithHeaders_("TenantPaystackTransactions", TENANT_PAYSTACK_TRANSACTION_HEADERS);
}

function findUser_(predicate) {
  const sheet = usersSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  const rows = sheet.getRange(2, 1, lastRow - 1, USER_HEADERS.length).getValues();
  for (let i = 0; i < rows.length; i++) {
    if (predicate(rows[i])) return { sheet: sheet, row: rows[i], rowNumber: i + 2 };
  }
  return null;
}

function userByEmail_(email) {
  const normalized = String(email || "").trim().toLowerCase();
  return findUser_(function(row) {
    return String(row[4] || "").trim().toLowerCase() === normalized;
  });
}

function userByGoogleSub_(googleSub) {
  return findUser_(function(row) {
    return String(row[7] || "") === String(googleSub || "");
  });
}

function userById_(id) {
  return findUser_(function(row) {
    return String(row[0] || "") === String(id || "");
  });
}

function publicUser_(row) {
  const trialEndDate = row[13] ? new Date(row[13]) : null;
  const subscriptionEndDate = row[14] ? new Date(row[14]) : null;
  return {
    id: String(row[0]),
    owner: String(row[2] || ""),
    business: String(row[3] || ""),
    email: String(row[4] || ""),
    accountType: normalizeAccountType_(row[15]),
    subscription: {
      status: String(row[8] || "pending"),
      plan: String(row[9] || "") || null,
      billingInterval: String(row[10] || "") || null,
      amount: Number(row[11] || 0),
      trialEndsAt: trialEndDate && !isNaN(trialEndDate.getTime())
        ? trialEndDate.toISOString()
        : null,
      endsAt: subscriptionEndDate && !isNaN(subscriptionEndDate.getTime())
        ? subscriptionEndDate.toISOString()
        : null
    }
  };
}

function normalizeAccountType_(value) {
  const accountType = String(value || "landlord");
  if (["landlord", "property_agent", "real_estate_agent"].indexOf(accountType) === -1) {
    throw new Error("Choose a valid account type.");
  }
  return accountType;
}

function latestSuccessfulPaystackTransaction_(accountId) {
  const sheet = paystackTransactionsSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  const rows = sheet.getRange(2, 1, lastRow - 1, PAYSTACK_TRANSACTION_HEADERS.length).getValues();
  for (let i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i][1]) === String(accountId) && String(rows[i][6]) === "paid") {
      return { row: rows[i], rowNumber: i + 2 };
    }
  }
  return null;
}

function addBillingPeriod_(startDate, interval) {
  const endDate = new Date(startDate);
  if (interval === "monthly") {
    const day = endDate.getDate();
    endDate.setDate(1);
    endDate.setMonth(endDate.getMonth() + 1);
    const lastDay = new Date(endDate.getFullYear(), endDate.getMonth() + 1, 0).getDate();
    endDate.setDate(Math.min(day, lastDay));
  } else if (interval === "yearly") {
    const month = endDate.getMonth();
    endDate.setFullYear(endDate.getFullYear() + 1);
    if (endDate.getMonth() !== month) endDate.setDate(0);
  } else {
    throw new Error("Choose a valid billing period.");
  }
  return endDate;
}

function ensureTrialState_(user) {
  if (!user) return user;
  const status = String(user.row[8] || "pending");
  if (status === "checkout_pending") return user;
  if (status === "active") {
    if (user.row[14]) return user;
    const lastPayment = latestSuccessfulPaystackTransaction_(user.row[0]);
    if (lastPayment) {
      const paidAt = lastPayment.row[8] ? new Date(lastPayment.row[8]) : new Date();
      const start = isNaN(paidAt.getTime()) ? new Date() : paidAt;
      const subscriptionEndsAt = addBillingPeriod_(start, String(lastPayment.row[3]));
      user.sheet.getRange(user.rowNumber, 15).setValue(subscriptionEndsAt);
      user.row[14] = subscriptionEndsAt;
      return user;
    }
  }
  if (user.row[13] || (status !== "pending" && status !== "active")) return user;
  const trialEndsAt = new Date(Date.now() + FREE_TRIAL_DAYS * 24 * 60 * 60 * 1000);
  user.sheet.getRange(user.rowNumber, 9).setValue("trial");
  user.sheet.getRange(user.rowNumber, 14).setValue(trialEndsAt);
  user.row[8] = "trial";
  user.row[13] = trialEndsAt;
  return user;
}

function portalAccessAllowed_(user) {
  if (!user || !user.subscription) return false;
  if (user.subscription.status === "active") {
    const subscriptionEndsAt = new Date(user.subscription.endsAt || "").getTime();
    return isFinite(subscriptionEndsAt) && subscriptionEndsAt > Date.now();
  }
  const trialEndsAt = new Date(user.subscription.trialEndsAt || "").getTime();
  return user.subscription.status === "trial" &&
    isFinite(trialEndsAt) && trialEndsAt > Date.now();
}

function requireWorkspaceWriteAccess_(session) {
  if (!portalAccessAllowed_(session.user)) {
    throw new Error("Your access period has ended. Subscribe to make changes to your workspace.");
  }
}

function newId_() {
  return Utilities.getUuid();
}

function newToken_() {
  return Utilities.getUuid().replace(/-/g, "") +
    Utilities.getUuid().replace(/-/g, "") +
    Utilities.getUuid().replace(/-/g, "");
}

function sha256Base64_(value) {
  const bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(value),
    Utilities.Charset.UTF_8
  );
  return Utilities.base64Encode(bytes);
}

function passwordHash_(password, salt) {
  const saltBytes = Utilities.newBlob(String(salt)).getBytes().concat([0, 0, 0, 1]);
  let block = Utilities.computeHmacSha256Signature(saltBytes, String(password));
  const output = block.slice();
  for (let round = 1; round < PASSWORD_HASH_ROUNDS; round++) {
    block = Utilities.computeHmacSha256Signature(block, String(password));
    for (let i = 0; i < output.length; i++) {
      const byte = (output[i] ^ block[i]) & 0xff;
      output[i] = byte > 127 ? byte - 256 : byte;
    }
  }
  return Utilities.base64Encode(output);
}

function sameValue_(left, right) {
  const a = String(left || "");
  const b = String(right || "");
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

function createAccountRow_(owner, business, email, password, googleSub, checkoutRequired, accountType) {
  const salt = password ? newToken_() : "";
  const passwordDigest = password ? passwordHash_(password, salt) : "";
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (userByEmail_(email)) throw new Error("An account already exists for that email. Sign in instead.");
    const row = [
      newId_(),
      new Date(),
      owner,
      business,
      email,
      salt,
      passwordDigest,
      googleSub || "",
      checkoutRequired ? "checkout_pending" : "trial",
      "",
      "",
      0,
      "",
      checkoutRequired ? "" : new Date(Date.now() + FREE_TRIAL_DAYS * 24 * 60 * 60 * 1000),
      "",
      normalizeAccountType_(accountType)
    ];
    usersSheet_().appendRow(row);
    return row;
  } finally {
    lock.releaseLock();
  }
}

function issueSession_(accountId) {
  const token = newToken_();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  sessionsSheet_().appendRow([sha256Base64_(token), accountId, expiresAt, new Date()]);
  return token;
}

function userWithSession_(row) {
  const user = ensureTrialState_(userById_(row[0]));
  return { ok: true, user: publicUser_(user.row), token: issueSession_(row[0]) };
}

function passwordSignupData_(data) {
  const owner = String(data.owner || "").trim();
  const business = String(data.business || "").trim();
  const email = String(data.email || "").trim().toLowerCase();
  const password = String(data.password || "");
  const accountType = normalizeAccountType_(data.accountType);
  if (!owner || owner.length > 120 || !business || business.length > 160 ||
      !isValidEmail_(email) || password.length < 8 || password.length > 256) {
    throw new Error("Enter your name, portfolio name, valid email, and a password of at least 8 characters.");
  }
  return {
    owner: owner,
    business: business,
    email: email,
    password: password,
    accountType: accountType,
    checkoutRequired: String(data.subscriptionIntent || "") === "subscribe"
  };
}

function verificationPayloadHash_(verificationId, values) {
  return Utilities.base64Encode(
    Utilities.computeHmacSha256Signature(JSON.stringify(values), verificationId)
  );
}

function emailVerificationPropertyKey_(email) {
  return "KEYFLOW_EMAIL_VERIFICATION_" + sha256Base64_(email).replace(/[^a-zA-Z0-9]/g, "");
}

function newEmailVerificationCode_() {
  const randomHex = Utilities.getUuid().replace(/-/g, "").slice(0, 8);
  return String(parseInt(randomHex, 16) % 1000000).padStart(6, "0");
}

function beginEmailVerification_(email, purpose, payloadValues, googleSub) {
  const properties = scriptProperties_();
  const key = emailVerificationPropertyKey_(email);
  const now = Date.now();
  const verificationId = newToken_();
  const code = newEmailVerificationCode_();
  const payloadHash = verificationPayloadHash_(verificationId, payloadValues);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const previousValue = properties.getProperty(key);
    const previous = previousValue ? JSON.parse(previousValue) : null;
    if (previous && now - Number(previous.lastSentAt) < EMAIL_VERIFICATION_RESEND_MS) {
      throw new Error("Please wait a minute before requesting another verification code.");
    }
    const withinWindow = previous &&
      now - Number(previous.windowStartedAt) < EMAIL_VERIFICATION_WINDOW_MS;
    const sentCount = withinWindow ? Number(previous.sentCount) : 0;
    if (sentCount >= EMAIL_VERIFICATION_MAX_SENDS) {
      throw new Error("Too many verification codes were requested. Please try again in an hour.");
    }
    const record = {
      email: email,
      purpose: purpose,
      tokenHash: sha256Base64_(verificationId),
      codeHash: sha256Base64_(verificationId + ":" + code),
      payloadHash: payloadHash,
      googleSub: googleSub || "",
      expiresAt: now + EMAIL_VERIFICATION_TTL_MS,
      attempts: 0,
      lastSentAt: now,
      windowStartedAt: withinWindow ? Number(previous.windowStartedAt) : now,
      sentCount: sentCount + 1
    };
    properties.setProperty(key, JSON.stringify(record));
  } finally {
    lock.releaseLock();
  }
  MailApp.sendEmail({
    to: email,
    subject: "Your Clasten Homes verification code",
    body: "Your Clasten Homes verification code is " + code +
      ". It expires in 10 minutes. If you did not request this, you can ignore this email."
  });
  return {
    ok: true,
    verificationRequired: true,
    verificationId: verificationId,
    email: email,
    expiresInSeconds: EMAIL_VERIFICATION_TTL_MS / 1000,
    resendInSeconds: EMAIL_VERIFICATION_RESEND_MS / 1000
  };
}

function beginPasswordSignupVerification_(data) {
  const signup = passwordSignupData_(data);
  if (userByEmail_(signup.email)) {
    throw new Error("An account already exists for that email. Sign in instead.");
  }
  const payload = [signup.owner, signup.business, signup.email, signup.password];
  if (signup.checkoutRequired) payload.push("subscribe");
  payload.push(signup.accountType);
  const result = beginEmailVerification_(
    signup.email,
    "password",
    payload,
    ""
  );
  return result;
}

function consumeEmailVerification_(data, email, purpose, payloadHash, googleSub) {
  const verificationId = String(data.verificationId || "");
  const code = String(data.code || "").trim();
  if (!verificationId || !/^\d{6}$/.test(code)) {
    throw new Error("Enter the six-digit verification code from your email.");
  }
  const properties = scriptProperties_();
  const key = emailVerificationPropertyKey_(email);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const stored = properties.getProperty(key);
    if (!stored) throw new Error("This verification code has expired. Request a new code.");
    const record = JSON.parse(stored);
    if (record.email !== email || record.purpose !== purpose ||
        !sameValue_(record.tokenHash, sha256Base64_(verificationId))) {
      throw new Error("This verification code is invalid or has expired. Request a new code.");
    }
    if (Number(record.expiresAt) <= Date.now()) {
      properties.deleteProperty(key);
      throw new Error("This verification code has expired. Request a new code.");
    }
    if (Number(record.attempts) >= EMAIL_VERIFICATION_MAX_ATTEMPTS) {
      throw new Error("Too many incorrect codes. Request a new verification code.");
    }
    if (!sameValue_(record.codeHash, sha256Base64_(verificationId + ":" + code))) {
      record.attempts = Number(record.attempts) + 1;
      properties.setProperty(key, JSON.stringify(record));
      throw new Error("That verification code is incorrect.");
    }
    if (!sameValue_(record.payloadHash, payloadHash) ||
        (googleSub && !sameValue_(record.googleSub, googleSub))) {
      throw new Error("The signup details do not match this verification request.");
    }
    properties.deleteProperty(key);
    return record;
  } finally {
    lock.releaseLock();
  }
}

function verifySignupEmail_(data) {
  if (data.idToken) {
    const profile = verifyGoogleToken_(data.idToken);
    const email = String(profile.email).trim().toLowerCase();
    if (userByEmail_(email)) {
      throw new Error("An account already exists for that email. Sign in instead.");
    }
    const owner = String(profile.name || email.split("@")[0]).trim();
    const business = owner + " Properties";
    const checkoutRequired = String(data.subscriptionIntent || "") === "subscribe";
    const accountType = normalizeAccountType_(data.accountType);
    const payload = [email, profile.sub, owner, business];
    if (checkoutRequired) payload.push("subscribe");
    payload.push(accountType);
    const payloadHash = verificationPayloadHash_(String(data.verificationId || ""), payload);
    consumeEmailVerification_(data, email, "google", payloadHash, profile.sub);
    const row = createAccountRow_(owner, business, email, "", profile.sub, checkoutRequired, accountType);
    const notifications = notifyAccountCreation_(row);
    const result = userWithSession_(row);
    result.created = true;
    result.notificationWarning = notifications;
    return result;
  }

  const signup = passwordSignupData_(data);
  if (userByEmail_(signup.email)) {
    throw new Error("An account already exists for that email. Sign in instead.");
  }
  const payload = [signup.owner, signup.business, signup.email, signup.password];
  if (signup.checkoutRequired) payload.push("subscribe");
  payload.push(signup.accountType);
  const payloadHash = verificationPayloadHash_(String(data.verificationId || ""), payload);
  consumeEmailVerification_(data, signup.email, "password", payloadHash, "");
  const row = createAccountRow_(
    signup.owner, signup.business, signup.email, signup.password, "", signup.checkoutRequired, signup.accountType
  );
  const notifications = notifyAccountCreation_(row);
  const result = userWithSession_(row);
  result.created = true;
  result.notificationWarning = notifications;
  return result;
}

function signInWithPassword_(data) {
  const email = String(data.email || "").trim().toLowerCase();
  const password = String(data.password || "");
  if (!isValidEmail_(email) || !password || password.length > 256) throw new Error("Enter a valid email and password.");
  const user = userByEmail_(email);
  if (!user || !user.row[5] || !user.row[6]) {
    throw new Error("We couldn't verify that email and password. If you registered with Google, use Continue with Google.");
  }
  if (!sameValue_(passwordHash_(password, user.row[5]), user.row[6])) {
    throw new Error("We couldn't verify that email and password.");
  }
  return userWithSession_(user.row);
}

function verifyGoogleToken_(idToken) {
  if (!idToken) throw new Error("Google sign-in did not return an ID token.");
  const response = UrlFetchApp.fetch(
    "https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(idToken),
    { muteHttpExceptions: true }
  );
  if (response.getResponseCode() !== 200) throw new Error("Google could not verify this sign-in. Please try again.");
  const profile = JSON.parse(response.getContentText());
  if (profile.aud !== GOOGLE_OAUTH_CLIENT_ID ||
      (profile.iss !== "https://accounts.google.com" && profile.iss !== "accounts.google.com") ||
      String(profile.email_verified).toLowerCase() !== "true" ||
      !profile.sub || !isValidEmail_(String(profile.email || "").toLowerCase())) {
    throw new Error("Google account verification failed.");
  }
  if (Number(profile.exp) * 1000 <= Date.now()) throw new Error("Google sign-in expired. Please try again.");
  return profile;
}

function signInWithGoogle_(data) {
  const profile = verifyGoogleToken_(data.idToken);
  const intent = String(data.intent || "signin");
  if (intent === "signup" && (userByGoogleSub_(profile.sub) || userByEmail_(profile.email))) {
    throw new Error("An account already exists for that email. Sign in instead.");
  }
  let user = userByGoogleSub_(profile.sub);
  if (!user) {
    user = userByEmail_(profile.email);
    if (user) {
      user.sheet.getRange(user.rowNumber, 8).setValue(profile.sub);
      user.row[7] = profile.sub;
    } else {
      const owner = String(profile.name || profile.email.split("@")[0]).trim();
      const business = owner + " Properties";
      const email = String(profile.email).trim().toLowerCase();
      const checkoutRequired = String(data.subscriptionIntent || "") === "subscribe";
      const accountType = normalizeAccountType_(data.accountType);
      const verificationPayload = [email, profile.sub, owner, business];
      if (checkoutRequired) verificationPayload.push("subscribe");
      verificationPayload.push(accountType);
      return beginEmailVerification_(
        email, "google", verificationPayload, profile.sub
      );
    }
  }
  const result = userWithSession_(user.row);
  result.created = false;
  return result;
}

function verifySession_(data) {
  const token = String(data.token || "");
  if (!token) throw new Error("Your session has expired. Please sign in again.");
  const hash = sha256Base64_(token);
  const sheet = sessionsSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) throw new Error("Your session has expired. Please sign in again.");
  const rows = sheet.getRange(2, 1, lastRow - 1, SESSION_HEADERS.length).getValues();
  for (let i = rows.length - 1; i >= 0; i--) {
    const expiry = new Date(rows[i][2]).getTime();
    if (sameValue_(rows[i][0], hash) && expiry > Date.now()) {
      const user = ensureTrialState_(userById_(rows[i][1]));
      if (!user) break;
      return { ok: true, user: publicUser_(user.row) };
    }
  }
  throw new Error("Your session has expired. Please sign in again.");
}

function deleteAccountRows_(sheet, accountId, accountIdColumn) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  const accountIds = sheet.getRange(2, accountIdColumn, lastRow - 1, 1).getValues();
  for (let i = accountIds.length - 1; i >= 0; i--) {
    if (String(accountIds[i][0]) === String(accountId)) {
      sheet.deleteRow(i + 2);
    }
  }
}

function deleteAccount_(data) {
  if (String(data.confirmation || "") !== "DELETE") {
    throw new Error("Confirm account deletion by typing DELETE.");
  }
  const session = verifySession_(data);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const user = userById_(session.user.id);
    if (!user) throw new Error("Your account could not be found.");
    const spreadsheetId = String(user.row[12] || "");
    if (spreadsheetId) {
      DriveApp.getFileById(spreadsheetId).setTrashed(true);
    }
    const documentFolderKey = "KEYFLOW_DOCUMENTS_FOLDER_" + session.user.id;
    const documentFolderId = scriptProperties_().getProperty(documentFolderKey);
    if (documentFolderId) {
      const documentFolder = DriveApp.getFolderById(documentFolderId);
      const documentFiles = documentFolder.getFiles();
      while (documentFiles.hasNext()) documentFiles.next().setTrashed(true);
      documentFolder.setTrashed(true);
      scriptProperties_().deleteProperty(documentFolderKey);
    }
    deleteAccountRows_(sessionsSheet_(), session.user.id, 2);
    deleteAccountRows_(paystackTransactionsSheet_(), session.user.id, 2);
    deleteAccountRows_(tenantPaystackTransactionsSheet_(), session.user.id, 2);
    scriptProperties_().deleteProperty(emailVerificationPropertyKey_(user.row[4]));
    scriptProperties_().deleteProperty(accountPaystackSecretPropertyKey_(session.user.id));
    scriptProperties_().deleteProperty(tenantRentWebhookPropertyKey_(session.user.id));
    user.sheet.deleteRow(user.rowNumber);
    return { ok: true, deleted: true };
  } finally {
    lock.releaseLock();
  }
}

function workspaceSpreadsheet_(userId) {
  const user = userById_(userId);
  if (!user) throw new Error("Your account could not be found.");
  const spreadsheetId = String(user.row[12] || "");
  const spreadsheet = spreadsheetId
    ? SpreadsheetApp.openById(spreadsheetId)
    : SpreadsheetApp.openById(createUserSpreadsheet_(user.row).id);
  return spreadsheet;
}

function workspaceSheet_(spreadsheet, name, headers) {
  const sheet = spreadsheet.getSheetByName(name) || spreadsheet.insertSheet(name);
  const width = Math.max(sheet.getLastColumn(), headers.length);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  } else {
    const currentHeaders = sheet.getRange(1, 1, 1, width).getValues()[0];
    const rentHeaderMigration = {
      Properties: { index: 4, previous: "Monthly rent (NGN)", current: "Annual rent (NGN)" },
      Tenants: { index: 6, previous: "Rent (NGN)", current: "Annual rent (NGN)" },
      Leases: { index: 4, previous: "Rent (NGN)", current: "Annual rent (NGN)" }
    }[name];
    if (rentHeaderMigration &&
        currentHeaders[rentHeaderMigration.index] === rentHeaderMigration.previous &&
        headers[rentHeaderMigration.index] === rentHeaderMigration.current) {
      currentHeaders[rentHeaderMigration.index] = rentHeaderMigration.current;
    }
    headers.forEach(function(header, index) {
      if (!currentHeaders[index]) currentHeaders[index] = header;
    });
    sheet.getRange(1, 1, 1, width).setValues([currentHeaders]);
  }
  sheet.setFrozenRows(1);
  return sheet;
}

function workspaceSheetRows_(spreadsheet, name, headers) {
  const sheet = workspaceSheet_(spreadsheet, name, headers);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  const width = Math.max(sheet.getLastColumn(), headers.length);
  return sheet.getRange(2, 1, lastRow - 1, width).getValues()
    .filter(function(row) {
      return row.some(function(value) { return value !== "" && value !== null; });
    });
}

function workspaceCellValue_(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value;
  const text = String(value);
  if (text.length > 49000) throw new Error("A workspace field exceeds the Google Sheets cell size limit.");
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

function workspaceDateCellValue_(value, spreadsheet) {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return workspaceCellValue_(value);
  }
  const text = value instanceof Date ? "" : String(value).trim();
  if (!(value instanceof Date) &&
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/.test(text)) {
    return workspaceCellValue_(value);
  }
  const date = value instanceof Date ? value : new Date(text);
  if (isNaN(date.getTime())) return workspaceCellValue_(value);
  const timezone = spreadsheet.getSpreadsheetTimeZone() || Session.getScriptTimeZone();
  return workspaceCellValue_(Utilities.formatDate(date, timezone, "yyyy-MM-dd"));
}

function formatWorkspaceDate_(value) {
  if (value === null || value === undefined || value === "") return "not specified";
  const text = String(value);
  const date = value instanceof Date
    ? value
    : /^\d{4}-\d{2}-\d{2}$/.test(text)
      ? Utilities.parseDate(text, Session.getScriptTimeZone(), "yyyy-MM-dd")
      : new Date(value);
  if (isNaN(date.getTime())) return String(value);
  return Utilities.formatDate(date, Session.getScriptTimeZone(), "d MMM yyyy");
}

function workspaceRecords_(workspace, key, maxRecords) {
  const records = workspace[key];
  if (!Array.isArray(records) || records.length > maxRecords) {
    throw new Error("Workspace data is invalid or contains too many " + key + " records.");
  }
  return records;
}

function writeWorkspaceSheet_(spreadsheet, name, headers, rows) {
  const sheet = workspaceSheet_(spreadsheet, name, headers);
  const lastRow = sheet.getLastRow();
  const width = Math.max(sheet.getLastColumn(), headers.length);
  const dateColumns = {
    Tenants: [8],
    Leases: [2, 3],
    Payments: [0],
    Maintenance: [5],
    Documents: [3],
    Inspections: [2],
    Viewings: [2],
    Deals: [5]
  }[name] || [];
  const normalizedRows = rows.map(function(row) {
    return row.map(function(value, index) {
      return dateColumns.indexOf(index) === -1
        ? value
        : workspaceDateCellValue_(value, spreadsheet);
    });
  });
  if (lastRow > 1) sheet.getRange(2, 1, lastRow - 1, width).clearContent();
  if (normalizedRows.length) {
    sheet.getRange(2, 1, normalizedRows.length, headers.length).setValues(normalizedRows);
  }
}

function workspaceDocuments_(spreadsheet) {
  return workspaceSheetRows_(spreadsheet, "Documents", [
    "Document name", "Type", "Related property / tenant", "Date", "File URL", "Notes", "Uploaded by", "Size",
    "Share with tenant email"
  ]).map(function(row) {
    return [
      row[0] || "", row[2] || "", row[6] || "", row[3] || "", row[4] || "", row[7] || "",
      String(row[8] || "").trim().toLowerCase()
    ];
  });
}

function workspaceSettingKey_(value) {
  const key = String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const aliases = {
    business: "business",
    owner: "owner",
    email: "email",
    phone: "phone",
    address: "address",
    bankname: "bankName",
    bankaccountname: "bankAccountName",
    accountname: "bankAccountName",
    bankaccountnumber: "bankAccountNumber",
    accountnumber: "bankAccountNumber"
  };
  return aliases[key] || "";
}

function readRentTransferReviews_(spreadsheet) {
  const sheet = spreadsheet.getSheetByName("RentTransferReviews");
  if (!sheet || sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, RENT_TRANSFER_REVIEW_HEADERS.length)
    .getValues()
    .filter(function(row) { return row.some(function(value) { return value !== "" && value !== null; }); })
    .map(function(row) { return row.slice(0, RENT_TRANSFER_REVIEW_HEADERS.length); });
}

function readWorkspace_(spreadsheet, includePropertyAgentData) {
  const properties = workspaceSheetRows_(spreadsheet, "Properties", [
    "Property name", "Address", "Units", "Occupied units", "Annual rent (NGN)", "Image URL", "Notes"
  ]).map(function(row) {
    return {
      name: row[0] || "",
      address: row[1] || "",
      units: row[2] || "",
      occupied: row[3] || "",
      rent: row[4] || "",
      image: row[5] || "",
      notes: row[6] || ""
    };
  });
  const tenants = workspaceSheetRows_(spreadsheet, "Tenants", [
    "Tenant name", "Email", "Phone", "Property", "Unit", "Lease status", "Annual rent (NGN)", "Notes", "Next payment date"
  ]).map(function(row) {
    return [row[0] || "", row[1] || "", row[3] || "", row[4] || "", row[5] || "", row[6] || "", row[8] || "", row[2] || ""];
  });
  const leases = workspaceSheetRows_(spreadsheet, "Leases", [
    "Tenant", "Property", "Start date", "End date", "Annual rent (NGN)", "Deposit (NGN)", "Status"
  ]).map(function(row) {
    return [row[0] || "", row[1] || "", row[2] || "", row[3] || "", row[4] || "", row[6] || ""];
  });
  const payments = workspaceSheetRows_(spreadsheet, "Payments", [
    "Date", "Tenant", "Property", "Amount (NGN)", "Method", "Status", "Reference"
  ]).map(function(row) {
    return [
      row[1] || "", row[2] || "", row[0] || "", row[3] || "",
      row[4] || "", row[5] || "", row[6] || ""
    ];
  });
  const maintenance = workspaceSheetRows_(spreadsheet, "Maintenance", [
    "Request", "Property", "Priority", "Tenant", "Status", "Submitted", "Details"
  ]).map(function(row) {
    return row.slice(0, 7);
  });
  const documents = workspaceDocuments_(spreadsheet);
  const clients = includePropertyAgentData
    ? workspaceSheetRows_(spreadsheet, "Clients", [
      "Client name", "Email", "Phone", "Portfolio / Properties", "Notes"
    ]).map(function(row) { return row.slice(0, 5); })
    : [];
  const inspections = includePropertyAgentData
    ? workspaceSheetRows_(spreadsheet, "Inspections", [
      "Property", "Inspection type", "Date", "Time", "Assigned to", "Status", "Notes"
    ]).map(function(row) { return row.slice(0, 7); })
    : [];
  const settings = {};
  workspaceSheetRows_(spreadsheet, "Settings", ["Setting", "Value"]).forEach(function(row) {
    const key = workspaceSettingKey_(row[0]);
    const value = row[1] == null ? "" : row[1];
    if (key && (value !== "" || !Object.prototype.hasOwnProperty.call(settings, key))) {
      settings[key] = value;
    }
  });
  return {
    properties: properties,
    tenants: tenants,
    leases: leases,
    payments: payments,
    maintenance: maintenance,
    documents: documents,
    clients: clients,
    inspections: inspections,
    settings: settings,
    rentTransferReviews: readRentTransferReviews_(spreadsheet)
  };
}

function realEstateWorkspaceSheets_() {
  return {
    listings: {
      name: "Listings",
      headers: ["Listing", "Property type", "Address", "Price (NGN)", "Listing type", "Status", "Description", "Image URL"],
      maxRecords: 10000
    },
    clients: {
      name: "Clients",
      headers: ["Name", "Email", "Phone", "Client type", "Budget (NGN)", "Notes"],
      maxRecords: 10000
    },
    leads: {
      name: "Leads",
      headers: ["Name", "Email", "Phone", "Interest", "Status", "Source", "Notes"],
      maxRecords: 10000
    },
    viewings: {
      name: "Viewings",
      headers: ["Listing", "Client", "Date", "Time", "Status", "Notes"],
      maxRecords: 10000
    },
    deals: {
      name: "Deals",
      headers: ["Listing", "Client", "Deal type", "Amount (NGN)", "Stage", "Close date", "Commission (NGN)"],
      maxRecords: 10000
    }
  };
}

function readRealEstateWorkspace_(spreadsheet) {
  const sheets = realEstateWorkspaceSheets_();
  const workspace = {};
  Object.keys(sheets).forEach(function(key) {
    const config = sheets[key];
    workspace[key] = workspaceSheetRows_(spreadsheet, config.name, config.headers)
      .map(function(row) { return row.slice(0, config.headers.length); });
  });
  const settings = {};
  workspaceSheetRows_(spreadsheet, "Settings", ["Setting", "Value"]).forEach(function(row) {
    const key = String(row[0] || "");
    if (["business", "owner", "email", "phone", "address"].indexOf(key) !== -1) {
      settings[key] = row[1] == null ? "" : row[1];
    }
  });
  workspace.settings = settings;
  return workspace;
}

function saveRealEstateWorkspace_(spreadsheet, workspace) {
  const sheets = realEstateWorkspaceSheets_();
  const records = {};
  Object.keys(sheets).forEach(function(key) {
    const config = sheets[key];
    records[key] = workspaceRecords_(workspace, key, config.maxRecords)
      .map(function(record) {
        if (!Array.isArray(record) || record.length < config.headers.length) {
          throw new Error("A " + key + " record is invalid.");
        }
        return record.slice(0, config.headers.length).map(workspaceCellValue_);
      });
  });
  const sourceSettings = workspace.settings;
  if (!sourceSettings || typeof sourceSettings !== "object" || Array.isArray(sourceSettings)) {
    throw new Error("Workspace settings are invalid.");
  }
  const settingNames = ["business", "owner", "email", "phone", "address"];
  const settings = settingNames.map(function(key) {
    return [workspaceCellValue_(key), workspaceCellValue_(sourceSettings[key])];
  });
  Object.keys(sheets).forEach(function(key) {
    const config = sheets[key];
    writeWorkspaceSheet_(spreadsheet, config.name, config.headers, records[key]);
  });
  writeWorkspaceSheet_(spreadsheet, "Settings", ["Setting", "Value"], settings);
}

function loadWorkspace_(data) {
  const session = verifySession_(data);
  const spreadsheet = workspaceSpreadsheet_(session.user.id);
  const workspace = session.user.accountType === "real_estate_agent"
    ? readRealEstateWorkspace_(spreadsheet)
    : readWorkspace_(spreadsheet, session.user.accountType === "property_agent");
  if (session.user.accountType !== "landlord") {
    delete workspace.settings.bankName;
    delete workspace.settings.bankAccountName;
    delete workspace.settings.bankAccountNumber;
    workspace.rentTransferReviews = [];
  }
  const dataKeys = session.user.accountType === "real_estate_agent"
    ? ["listings", "clients", "leads", "viewings", "deals"]
    : session.user.accountType === "property_agent"
      ? ["properties", "tenants", "leases", "payments", "maintenance", "documents", "clients", "inspections"]
      : ["properties", "tenants", "leases", "payments", "maintenance", "documents"];
  const hasData = dataKeys
    .some(function(key) { return workspace[key].length > 0; }) ||
    Object.keys(workspace.settings).length > 0;
  return { ok: true, workspace: workspace, hasData: hasData };
}

function loadMaintenanceNotifications_(data) {
  const session = verifySession_(data);
  if (session.user.accountType !== "landlord") {
    throw new Error("Maintenance notifications are only available in a Landlord workspace.");
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const maintenance = workspaceSheetRows_(workspaceSpreadsheet_(session.user.id), "Maintenance", [
      "Request", "Property", "Priority", "Tenant", "Status", "Submitted", "Details"
    ]).map(function(row) {
      return row.slice(0, 7);
    });
    return { ok: true, maintenance: maintenance };
  } finally {
    lock.releaseLock();
  }
}

function tenantPortalTenantKey_(accountId, email) {
  const emailHash = sha256Base64_(String(email || "").trim().toLowerCase())
    .replace(/[^a-zA-Z0-9]/g, "");
  return "CLASTEN_TENANT_PORTAL_" + accountId + "_" + emailHash;
}

function tenantPortalTokenKey_(tokenHash) {
  return "CLASTEN_TENANT_PORTAL_TOKEN_" +
    String(tokenHash || "").replace(/[^a-zA-Z0-9]/g, "");
}

function requireLandlordSession_(data) {
  const session = verifySession_(data);
  requireWorkspaceWriteAccess_(session);
  if (session.user.accountType !== "landlord") {
    throw new Error("Tenant portal links can only be managed from a Landlord workspace.");
  }
  return session;
}

function deleteTenantPortalLinks_(properties, accountId, email) {
  const tokenPrefix = "CLASTEN_TENANT_PORTAL_TOKEN_";
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const storedProperties = properties.getProperties();
  let deleted = 0;
  Object.keys(storedProperties).forEach(function(key) {
    if (key.indexOf(tokenPrefix) !== 0) return;
    let link;
    try { link = JSON.parse(storedProperties[key]); }
    catch (_) { return; }
    if (String(link.accountId) === String(accountId) &&
        String(link.tenantEmail || "").trim().toLowerCase() === normalizedEmail) {
      properties.deleteProperty(key);
      deleted += 1;
    }
  });
  return deleted;
}

function createTenantPortalLink_(data) {
  const session = requireLandlordSession_(data);
  const email = String(data.email || "").trim().toLowerCase();
  if (!isValidEmail_(email)) throw new Error("Enter a valid tenant email address.");
  const workspace = readWorkspace_(workspaceSpreadsheet_(session.user.id));
  const tenantMatches = workspace.tenants.filter(function(tenant) {
    return String(tenant[1] || "").trim().toLowerCase() === email;
  });
  if (tenantMatches.length !== 1) {
    throw new Error(tenantMatches.length
      ? "More than one tenant profile uses this email. Resolve the duplicate before creating a portal link."
      : "No tenant profile has this email. Add the tenant first.");
  }
  const tenantName = String(tenantMatches[0][0] || "");
  if (!tenantName || workspace.tenants.filter(function(tenant) {
    return String(tenant[0] || "") === tenantName;
  }).length !== 1) {
    throw new Error("This tenant shares a name with another profile. Rename one profile before creating a portal link.");
  }

  const properties = scriptProperties_();
  const tenantKey = tenantPortalTenantKey_(session.user.id, email);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    deleteTenantPortalLinks_(properties, session.user.id, email);
    const token = newToken_();
    const tokenHash = sha256Base64_(token);
    const expiresAt = Date.now() + TENANT_PORTAL_LINK_DAYS * 24 * 60 * 60 * 1000;
    properties.setProperty(tenantKey, JSON.stringify({
      tokenHash: tokenHash,
      expiresAt: expiresAt
    }));
    properties.setProperty(tenantPortalTokenKey_(tokenHash), JSON.stringify({
      accountId: session.user.id,
      tenantEmail: email,
      expiresAt: expiresAt
    }));
    return {
      ok: true,
      token: token,
      expiresAt: new Date(expiresAt).toISOString(),
      tenantPhone: String(tenantMatches[0][7] || "")
    };
  } finally {
    lock.releaseLock();
  }
}

function emailTenantPortalLink_(data) {
  const session = requireLandlordSession_(data);
  const token = String(data.portalToken || "");
  const link = verifyTenantPortalToken_(token);
  if (link.accountId !== session.user.id) {
    throw new Error("This tenant portal link does not belong to your Landlord workspace.");
  }

  const portalUrl = String(data.portalUrl || "").trim();
  const originMatch = portalUrl.match(/^(https?:\/\/[^/?#]+)/i);
  const urlTokenMatch = portalUrl.match(/[?&]tenant_access=([a-f0-9]{96})(?:[&#]|$)/i);
  if (!originMatch || configuredOrigins_().indexOf(originMatch[1]) === -1 ||
      !urlTokenMatch || urlTokenMatch[1] !== token) {
    throw new Error("The tenant portal URL is invalid or does not match this link.");
  }

  const workspace = readWorkspace_(workspaceSpreadsheet_(session.user.id));
  const tenantMatches = workspace.tenants.filter(function(tenant) {
    return String(tenant[1] || "").trim().toLowerCase() === link.tenantEmail;
  });
  if (tenantMatches.length !== 1) {
    throw new Error("This tenant profile is no longer available. Generate a new portal link after checking the tenant profile.");
  }

  MailApp.sendEmail({
    to: link.tenantEmail,
    subject: "Your Clasten Homes tenant portal access",
    body: "Hello " + String(tenantMatches[0][0] || "there") + ",\n\n" +
      "Your landlord has shared your Clasten Homes tenant portal. Open this link to view your rental information, payment history, shared documents, and maintenance requests:\n\n" +
      portalUrl +
      "\n\nNo password or code is needed. This link expires in " + TENANT_PORTAL_LINK_DAYS +
      " days. Please keep it private."
  });
  return { ok: true, email: link.tenantEmail };
}

function revokeTenantPortalLink_(data) {
  const session = requireLandlordSession_(data);
  const email = String(data.email || "").trim().toLowerCase();
  if (!isValidEmail_(email)) throw new Error("Enter a valid tenant email address.");
  const properties = scriptProperties_();
  const tenantKey = tenantPortalTenantKey_(session.user.id, email);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const existing = properties.getProperty(tenantKey);
    const deletedLinks = deleteTenantPortalLinks_(properties, session.user.id, email);
    if (existing) properties.deleteProperty(tenantKey);
    return { ok: true, revoked: Boolean(existing) || deletedLinks > 0 };
  } finally {
    lock.releaseLock();
  }
}

function verifyTenantPortalToken_(token) {
  const normalizedToken = String(token || "");
  if (!/^[a-f0-9]{96}$/.test(normalizedToken)) {
    throw new Error("This tenant portal link is invalid or has expired.");
  }
  const tokenHash = sha256Base64_(normalizedToken);
  const properties = scriptProperties_();
  const tokenKey = tenantPortalTokenKey_(tokenHash);
  const serialized = properties.getProperty(tokenKey);
  if (!serialized) throw new Error("This tenant portal link is invalid or has expired.");

  let link;
  try { link = JSON.parse(serialized); }
  catch (_) {
    properties.deleteProperty(tokenKey);
    throw new Error("This tenant portal link is invalid or has expired.");
  }
  const expiresAt = Number(link.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    properties.deleteProperty(tokenKey);
    if (link.accountId && link.tenantEmail) {
      const tenantKey = tenantPortalTenantKey_(link.accountId, link.tenantEmail);
      const tenantLink = properties.getProperty(tenantKey);
      if (tenantLink) {
        try {
          if (JSON.parse(tenantLink).tokenHash === tokenHash) properties.deleteProperty(tenantKey);
        } catch (_) {
          properties.deleteProperty(tenantKey);
        }
      }
    }
    throw new Error("This tenant portal link is invalid or has expired.");
  }

  const owner = userById_(link.accountId);
  if (!owner) throw new Error("This tenant portal link is invalid or has expired.");
  const ownerAccount = publicUser_(owner.row);
  if (ownerAccount.accountType !== "landlord" || !portalAccessAllowed_(ownerAccount)) {
    throw new Error("This tenant portal link is currently unavailable.");
  }
  return {
    accountId: ownerAccount.id,
    tenantEmail: String(link.tenantEmail || "").trim().toLowerCase()
  };
}

function tenantPortalWorkspace_(link) {
  const workspace = readWorkspace_(workspaceSpreadsheet_(link.accountId));
  const tenantMatches = workspace.tenants.filter(function(tenant) {
    return String(tenant[1] || "").trim().toLowerCase() === link.tenantEmail;
  });
  if (tenantMatches.length !== 1) {
    throw new Error("This tenant portal link is invalid or has expired.");
  }
  const tenant = tenantMatches[0];
  if (workspace.tenants.filter(function(record) {
    return String(record[0] || "") === String(tenant[0] || "");
  }).length !== 1) {
    throw new Error("This tenant portal is unavailable. Ask your landlord to check the tenant profile.");
  }
  const bankTransferDetails = {
    bankName: String(workspace.settings.bankName || "").trim(),
    accountName: String(workspace.settings.bankAccountName || "").trim(),
    accountNumber: String(workspace.settings.bankAccountNumber || "").trim()
  };
  const hasBankTransferDetails = bankTransferDetails.bankName ||
    bankTransferDetails.accountName || bankTransferDetails.accountNumber;
  return {
    tenant: tenant,
    payments: workspace.payments.filter(function(payment) {
      return String(payment[0] || "") === String(tenant[0] || "");
    }).slice(-1000),
    rentPaymentsEnabled: Boolean(scriptProperties_().getProperty(
      accountPaystackSecretPropertyKey_(link.accountId)
    )),
    documents: workspace.documents.filter(function(document) {
      return String(document[6] || "").trim().toLowerCase() === link.tenantEmail;
    }).slice(-500),
    bankTransferDetails: hasBankTransferDetails ? bankTransferDetails : null,
    rentTransferReviews: workspace.rentTransferReviews.filter(function(review) {
      return String(review[1] || "").trim().toLowerCase() === link.tenantEmail;
    }).slice(-100).map(function(review) {
      const tenantReview = review.slice();
      tenantReview[8] = "";
      return tenantReview;
    }),
    maintenance: workspace.maintenance.filter(function(request) {
      return String(request[3] || "") === String(tenant[0] || "");
    }).slice(-500)
  };
}

function validRentTransferDate_(value) {
  const text = String(value || "").trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCFullYear() === Number(match[1]) &&
    date.getUTCMonth() === Number(match[2]) - 1 &&
    date.getUTCDate() === Number(match[3]);
}

function rentTransferReviewSheet_(spreadsheet) {
  return workspaceSheet_(spreadsheet, "RentTransferReviews", RENT_TRANSFER_REVIEW_HEADERS);
}

function storeTenantRentTransferReceipt_(link, data) {
  const fileName = String(data.fileName || "").replace(/[\\/\u0000-\u001f]/g, "_").trim();
  const mimeType = workspaceUploadMimeType_(fileName, data.mimeType);
  const encoded = String(data.fileData || "");
  const maxEncodedLength = Math.ceil(MAX_DOCUMENT_UPLOAD_BYTES / 3) * 4;
  if (!fileName || fileName.length > 255) {
    throw new Error("Choose a receipt with a valid file name.");
  }
  if (!/^(image\/(jpeg|png)|application\/pdf)$/.test(mimeType)) {
    throw new Error("Upload the bank receipt as a JPEG, PNG, or PDF.");
  }
  if (!encoded || encoded.length > maxEncodedLength || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error("The receipt is empty, invalid, or larger than 5 MB.");
  }
  let bytes;
  try { bytes = Utilities.base64Decode(encoded); }
  catch (_) { throw new Error("The receipt could not be decoded."); }
  if (!bytes.length || bytes.length > MAX_DOCUMENT_UPLOAD_BYTES) {
    throw new Error("The receipt is empty or larger than 5 MB.");
  }
  const validBytes = mimeType === "application/pdf"
    ? String.fromCharCode.apply(null, bytes.slice(0, 5)) === "%PDF-"
    : workspaceImageBytesMatchMimeType_(bytes, mimeType);
  if (!validBytes) throw new Error("The receipt contents do not match the selected file type.");
  const landlord = userById_(link.accountId);
  const landlordEmail = String(landlord && landlord.row[4] || "").trim().toLowerCase();
  if (!landlordEmail) throw new Error("The landlord account email could not be verified.");

  const properties = scriptProperties_();
  const folderKey = "KEYFLOW_DOCUMENTS_FOLDER_" + link.accountId;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  let folder;
  try {
    const existingFolderId = properties.getProperty(folderKey);
    folder = existingFolderId
      ? DriveApp.getFolderById(existingFolderId)
      : DriveApp.createFolder("Clasten Homes documents - " + link.accountId);
    if (!existingFolderId) properties.setProperty(folderKey, folder.getId());
  } finally {
    lock.releaseLock();
  }

  const file = folder.createFile(Utilities.newBlob(bytes, mimeType, fileName));
  const ownerEmail = String(Session.getEffectiveUser().getEmail() || "").trim().toLowerCase();
  if (landlordEmail !== ownerEmail) {
    try { file.addViewer(landlordEmail); }
    catch (error) {
      file.setTrashed(true);
      throw new Error("The receipt was uploaded but could not be shared with the landlord: " +
        (error.message || "check the landlord's Google Drive access."));
    }
  }
  return file;
}

function submitTenantBankTransfer_(data) {
  const link = verifyTenantPortalToken_(data.token);
  const transferDate = String(data.transferDate || "").trim();
  const bankReference = String(data.bankReference || "").trim().slice(0, 120);
  const amount = Number(data.amount);
  if (!Number.isFinite(amount) || amount <= 0 ||
      !Number.isSafeInteger(Math.round(amount * 100)) ||
      Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001) {
    throw new Error("Enter a valid amount paid.");
  }
  if (!validRentTransferDate_(transferDate)) throw new Error("Enter a valid transfer date.");
  if (/[\r\n]/.test(String(data.bankReference || ""))) {
    throw new Error("The transfer reference is invalid.");
  }
  const spreadsheet = workspaceSpreadsheet_(link.accountId);
  const initialWorkspace = readWorkspace_(spreadsheet);
  const matchingTenants = initialWorkspace.tenants.filter(function(tenant) {
    return String(tenant[1] || "").trim().toLowerCase() === link.tenantEmail;
  });
  if (matchingTenants.length !== 1) throw new Error("This tenant profile is unavailable.");
  const initialTenant = matchingTenants[0];
  const settings = initialWorkspace.settings;
  if (!settings.bankName || !settings.bankAccountName || !settings.bankAccountNumber) {
    throw new Error("The landlord has not added bank transfer details yet.");
  }
  const property = String(initialTenant[2] || "").trim();
  const dueDate = tenantPaymentDateKey_(initialTenant[6]);
  const rentAmount = Number(initialTenant[5]);
  if (!property || !validRentTransferDate_(dueDate) ||
      !Number.isFinite(rentAmount) || rentAmount <= 0 ||
      Math.round(rentAmount * 100) !== Number((rentAmount * 100).toFixed(0))) {
    throw new Error("Your landlord needs to complete your rent and next payment details.");
  }
  const file = storeTenantRentTransferReceipt_(link, data);
  const lock = LockService.getScriptLock();
  let lockAcquired = false;
  try {
    lock.waitLock(10000);
    lockAcquired = true;
    const workspace = readWorkspace_(spreadsheet);
    const tenants = workspace.tenants.filter(function(tenant) {
      return String(tenant[1] || "").trim().toLowerCase() === link.tenantEmail;
    });
    if (tenants.length !== 1 ||
        String(tenants[0][0] || "") !== String(initialTenant[0] || "") ||
        String(tenants[0][2] || "").trim() !== property ||
        tenantPaymentDateKey_(tenants[0][6]) !== dueDate) {
      throw new Error("Your rent details changed while the receipt was uploading. Reload the tenant portal and try again.");
    }
    const reviewSheet = rentTransferReviewSheet_(spreadsheet);
    const reviews = readRentTransferReviews_(spreadsheet);
    const installmentReviews = reviews.filter(function(review) {
      return String(review[1] || "").trim().toLowerCase() === link.tenantEmail &&
        String(review[3] || "") === property &&
        tenantPaymentDateKey_(review[4]) === dueDate;
    });
    const approvedAmount = installmentReviews.filter(function(review) {
      return String(review[9] || "").toLowerCase() === "approved";
    }).reduce(function(sum, review) { return sum + Number(review[5] || 0); }, 0);
    const pendingAmount = installmentReviews.filter(function(review) {
      return String(review[9] || "").toLowerCase() === "pending review";
    }).reduce(function(sum, review) { return sum + Number(review[5] || 0); }, 0);
    const remaining = rentAmount - approvedAmount - pendingAmount;
    if (remaining <= 0 || amount > remaining + 0.005) {
      throw new Error("This receipt amount is greater than the remaining rent balance.");
    }
    const paymentSheet = workspaceSheet_(spreadsheet, "Payments", [
      "Date", "Tenant", "Property", "Amount (NGN)", "Method", "Status", "Reference"
    ]);
    const paymentRows = workspace.payments.filter(function(payment) {
      return String(payment[0] || "") === String(tenants[0][0] || "") &&
        String(payment[1] || "") === property &&
        tenantPaymentDateKey_(payment[2]) === dueDate;
    });
    if (paymentRows.length > 1 ||
        (paymentRows.length === 1 && String(paymentRows[0][5] || "").toLowerCase() === "paid")) {
      throw new Error("This rent installment is already paid or has duplicate records.");
    }
    if (paymentRows.length === 1 && String(paymentRows[0][6] || "").trim()) {
      throw new Error("An online rent checkout is already in progress for this installment.");
    }
    if (paymentRows.length === 0) {
      paymentSheet.appendRow([
        dueDate, tenants[0][0], property, rentAmount, "Bank transfer", "Pending review", ""
      ]);
    } else {
      const sheetRows = paymentSheet.getRange(2, 1, paymentSheet.getLastRow() - 1, 7).getValues();
      const rowIndex = sheetRows.findIndex(function(row) {
        return String(row[1] || "") === String(tenants[0][0] || "") &&
          String(row[2] || "") === property &&
          tenantPaymentDateKey_(row[0]) === dueDate;
      });
      if (rowIndex < 0) throw new Error("The rent record could not be located.");
      paymentSheet.getRange(rowIndex + 2, 5, 1, 2).setValues([["Bank transfer", "Pending review"]]);
    }
    const reviewId = Utilities.getUuid();
    const reviewRow = [
      reviewId, link.tenantEmail, String(tenants[0][0] || ""), property, dueDate,
      amount, transferDate, bankReference, file.getUrl(), "Pending review", new Date(), "", ""
    ];
    reviewSheet.appendRow(reviewRow);
    return { ok: true, review: reviewRow.map(function(value, index) {
      return index === 8 ? "" : value;
    }) };
  } catch (error) {
    file.setTrashed(true);
    throw error;
  } finally {
    if (lockAcquired) lock.releaseLock();
  }
}

function reviewTenantBankTransfer_(data) {
  const session = requireLandlordSession_(data);
  const reviewId = String(data.reviewId || "").trim();
  const decision = String(data.decision || "").trim().toLowerCase();
  const reviewNote = String(data.reviewNote || "").trim().slice(0, 500);
  if (!/^[a-f0-9-]{36}$/i.test(reviewId) || !["approve", "reject"].includes(decision)) {
    throw new Error("Choose a valid bank transfer review action.");
  }
  if (decision === "reject" && !reviewNote) {
    throw new Error("Enter a reason before marking this receipt incomplete.");
  }
  const spreadsheet = workspaceSpreadsheet_(session.user.id);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = rentTransferReviewSheet_(spreadsheet);
    const reviews = readRentTransferReviews_(spreadsheet);
    const reviewIndex = reviews.findIndex(function(review) { return String(review[0]) === reviewId; });
    if (reviewIndex < 0) throw new Error("This bank transfer receipt could not be found.");
    const review = reviews[reviewIndex];
    if (String(review[9] || "").toLowerCase() !== "pending review") {
      throw new Error("This receipt has already been reviewed.");
    }
    const workspace = readWorkspace_(spreadsheet);
    const tenant = workspace.tenants.find(function(record) {
      return String(record[1] || "").trim().toLowerCase() === String(review[1] || "").toLowerCase();
    });
    if (!tenant) throw new Error("The tenant profile for this receipt could not be found.");
    const paymentSheet = workspaceSheet_(spreadsheet, "Payments", [
      "Date", "Tenant", "Property", "Amount (NGN)", "Method", "Status", "Reference"
    ]);
    const ledgerRows = paymentSheet.getLastRow() < 2
      ? []
      : paymentSheet.getRange(2, 1, paymentSheet.getLastRow() - 1, 7).getValues();
    const matches = ledgerRows.map(function(row, index) {
      return { row: row, rowNumber: index + 2 };
    }).filter(function(item) {
      return String(item.row[1] || "") === String(review[2] || "") &&
        String(item.row[2] || "") === String(review[3] || "") &&
        tenantPaymentDateKey_(item.row[0]) === tenantPaymentDateKey_(review[4]);
    });
    if (matches.length !== 1) throw new Error("The rent installment could not be matched uniquely.");
    const payment = matches[0];
    if (String(payment.row[5] || "").toLowerCase() === "paid" &&
        String(payment.row[4] || "").toLowerCase() !== "bank transfer") {
      throw new Error("This rent installment has already been paid through another method.");
    }
    const installmentReviews = reviews.filter(function(item) {
      return String(item[1] || "").trim().toLowerCase() === String(review[1] || "").toLowerCase() &&
        String(item[3] || "") === String(review[3] || "") &&
        tenantPaymentDateKey_(item[4]) === tenantPaymentDateKey_(review[4]);
    });
    const approvedAmount = installmentReviews.filter(function(item) {
      return String(item[9] || "").toLowerCase() === "approved";
    }).reduce(function(sum, item) { return sum + Number(item[5] || 0); }, 0);
    const installmentAmount = Number(payment.row[3]);
    if (decision === "approve" && approvedAmount + Number(review[5]) > installmentAmount + 0.005) {
      throw new Error("Approving this receipt would exceed the annual rent amount.");
    }
    review[9] = decision === "approve" ? "Approved" : "Incomplete";
    review[11] = new Date();
    review[12] = reviewNote;
    const physicalRow = reviewIndex + 2;
    sheet.getRange(physicalRow, 1, 1, RENT_TRANSFER_REVIEW_HEADERS.length).setValues([review]);

    const totalApproved = approvedAmount + (decision === "approve" ? Number(review[5]) : 0);
    const hasPending = installmentReviews.some(function(item) {
      return String(item[0]) !== reviewId && String(item[9] || "").toLowerCase() === "pending review";
    });
    const paymentStatus = totalApproved >= installmentAmount - 0.005
      ? "Paid"
      : totalApproved > 0 ? "Partially paid" : hasPending ? "Pending review" : "Pending";
    const paymentDate = paymentStatus === "Paid" ? review[6] : payment.row[0];
    paymentSheet.getRange(payment.rowNumber, 1, 1, 7).setValues([[
      paymentDate, payment.row[1], payment.row[2], payment.row[3],
      totalApproved > 0 || decision === "approve" ? "Bank transfer" : payment.row[4],
      paymentStatus, payment.row[6]
    ]]);
    return { ok: true, status: review[9], paymentStatus: paymentStatus };
  } finally {
    lock.releaseLock();
  }
}

function tenantPaystackTransactionByReference_(reference) {
  const sheet = tenantPaystackTransactionsSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  const rows = sheet.getRange(2, 1, lastRow - 1, TENANT_PAYSTACK_TRANSACTION_HEADERS.length).getValues();
  for (let index = rows.length - 1; index >= 0; index--) {
    if (String(rows[index][0]) === reference) {
      return { sheet: sheet, row: rows[index], rowNumber: index + 2 };
    }
  }
  return null;
}

function tenantPaymentDateKey_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), "yyyy-MM-dd");
  }
  return String(value || "").trim();
}

function nextAnnualRentPaymentDate_(dateKey) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ""));
  if (!match) throw new Error("The rent payment due date is invalid.");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day) {
    throw new Error("The rent payment due date is invalid.");
  }
  const nextYear = year + 1;
  const nextDay = Math.min(day, new Date(Date.UTC(nextYear, month, 0)).getUTCDate());
  return String(nextYear).padStart(4, "0") + "-" +
    String(month).padStart(2, "0") + "-" + String(nextDay).padStart(2, "0");
}

function advanceTenantNextRentDate_(spreadsheet, tenantEmail, dueDate) {
  const target = tenantSheetRowForEmail_(spreadsheet, tenantEmail);
  let nextDate = tenantPaymentDateKey_(target.row[8]);
  if (nextDate === dueDate) {
    nextDate = nextAnnualRentPaymentDate_(dueDate);
    target.sheet.getRange(target.rowNumber, 9).setValue(
      Utilities.parseDate(nextDate, Session.getScriptTimeZone(), "yyyy-MM-dd")
    );
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) {
    ensureScheduledTenantRentPayment_(spreadsheet, target.row, nextDate);
  }
  return nextDate;
}

function ensureScheduledTenantRentPayment_(spreadsheet, tenant, dueDate) {
  const tenantName = String(tenant[0] || "");
  const property = String(tenant[3] || "").trim();
  const amount = Number(tenant[6]);
  if (!tenantName || !property || !Number.isFinite(amount) || amount <= 0) return;
  const headers = ["Date", "Tenant", "Property", "Amount (NGN)", "Method", "Status", "Reference"];
  const sheet = workspaceSheet_(spreadsheet, "Payments", headers);
  const rows = workspaceSheetRows_(spreadsheet, "Payments", headers);
  const alreadyExists = rows.some(function(row) {
    return String(row[1] || "") === tenantName &&
      String(row[2] || "") === property &&
      tenantPaymentDateKey_(row[0]) === dueDate;
  });
  if (alreadyExists) return;
  sheet.appendRow([
    Utilities.parseDate(dueDate, Session.getScriptTimeZone(), "yyyy-MM-dd"),
    tenantName, property, amount, "Paystack", "Scheduled", ""
  ]);
}

function initializeTenantRentPayment_(data) {
  const link = verifyTenantPortalToken_(data.token);
  const tenantProfilePayment = data.paymentSource === "tenantProfile";
  const paymentIndex = Number(data.paymentIndex);
  if (!tenantProfilePayment && (String(data.paymentIndex == null ? "" : data.paymentIndex).trim() === "" ||
      !Number.isSafeInteger(paymentIndex) || paymentIndex < 0)) {
    throw new Error("Choose a valid rent payment.");
  }
  const spreadsheet = workspaceSpreadsheet_(link.accountId);
  let workspace = readWorkspace_(spreadsheet);
  let tenant = workspace.tenants.filter(function(record) {
    return String(record[1] || "").trim().toLowerCase() === link.tenantEmail;
  });
  if (tenant.length !== 1 || !tenantNameIsUnique_(
    tenantSheetRowForEmail_(spreadsheet, link.tenantEmail), String(tenant[0][0] || "")
  )) {
    throw new Error("This tenant portal is unavailable. Ask your landlord to check the tenant profile.");
  }
  const paystackSecret = configuredAccountPaystackSecret_(link.accountId);
  let tenantName = String(tenant[0][0] || "");
  let payments = workspace.payments.filter(function(payment) {
    return String(payment[0] || "") === tenantName;
  }).slice(-1000);
  let payment;
  const paymentSheet = workspaceSheet_(spreadsheet, "Payments", [
    "Date", "Tenant", "Property", "Amount (NGN)", "Method", "Status", "Reference"
  ]);
  if (tenantProfilePayment) {
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      workspace = readWorkspace_(spreadsheet);
      tenant = workspace.tenants.filter(function(record) {
        return String(record[1] || "").trim().toLowerCase() === link.tenantEmail;
      });
      if (tenant.length !== 1 || !tenantNameIsUnique_(
        tenantSheetRowForEmail_(spreadsheet, link.tenantEmail), String(tenant[0][0] || "")
      )) {
        throw new Error("This tenant portal is unavailable. Ask your landlord to check the tenant profile.");
      }
      tenantName = String(tenant[0][0] || "");
      const propertyName = String(tenant[0][2] || "").trim();
      const dueDate = tenantPaymentDateKey_(tenant[0][6]);
      const dueDateValue = new Date(dueDate + "T00:00:00Z");
      const amount = Number(tenant[0][5]);
      if (!propertyName || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) ||
          isNaN(dueDateValue.getTime()) || dueDateValue.toISOString().slice(0, 10) !== dueDate) {
        throw new Error("Your landlord needs to set a valid next payment date and property before you can pay rent.");
      }
      if (!Number.isFinite(amount) || amount <= 0 || !Number.isSafeInteger(Math.round(amount * 100)) ||
          Math.round(amount * 100) <= 0) {
        throw new Error("Your landlord needs to set a valid annual rent amount before you can pay rent.");
      }
      payments = workspace.payments.filter(function(record) {
        return String(record[0] || "") === tenantName;
      }).slice(-1000);
      const currentInstallments = payments.filter(function(record) {
        return String(record[1] || "") === propertyName &&
          tenantPaymentDateKey_(record[2]) === dueDate;
      });
      if (currentInstallments.length > 1) {
        throw new Error("This rent installment has duplicate payment records. Ask your landlord to review the Payments list.");
      }
      if (currentInstallments.length === 1) {
        payment = currentInstallments[0];
        if (String(payment[5] || "").trim().toLowerCase() === "paid") {
          throw new Error("This rent installment has already been paid.");
        }
        if (Number(payment[3]) !== amount) {
          throw new Error("The rent amount changed. Ask your landlord to update the payment record before checkout.");
        }
        if (String(payment[6] || "").trim()) {
          throw new Error("A payment is already in progress for this rent installment.");
        }
      } else {
        payment = [tenantName, propertyName, dueDate, amount, "Paystack", "Pending", ""];
        paymentSheet.appendRow([
          dueDate, tenantName, propertyName, amount, "Paystack", "Pending", ""
        ]);
      }
    } finally {
      lock.releaseLock();
    }
  } else {
    payment = payments[paymentIndex];
    if (!payment || String(payment[5] || "").trim().toLowerCase() === "paid") {
      throw new Error("This rent payment is unavailable or has already been paid.");
    }
  }
  const installmentReviews = workspace.rentTransferReviews.filter(function(review) {
    return String(review[1] || "").trim().toLowerCase() === link.tenantEmail &&
      String(review[2] || "") === String(payment[0] || "") &&
      String(review[3] || "") === String(payment[1] || "") &&
      tenantPaymentDateKey_(review[4]) === tenantPaymentDateKey_(payment[2]);
  });
  if (installmentReviews.some(function(review) {
    return String(review[9] || "").trim().toLowerCase() === "pending review" ||
      String(review[9] || "").trim().toLowerCase() === "approved";
  })) {
    throw new Error("A bank transfer receipt is pending review or has already been approved for this installment. Use the bank transfer option for any remaining balance to avoid duplicate payment.");
  }
  const amount = Number(payment[3]);
  const amountKobo = Math.round(amount * 100);
  if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
    throw new Error("The landlord's rent record has an invalid payment amount.");
  }

  const rows = paymentSheet.getLastRow() < 2
    ? []
    : paymentSheet.getRange(2, 1, paymentSheet.getLastRow() - 1, 7).getValues();
  const matches = rows.map(function(row, index) {
    return { row: row, rowNumber: index + 2 };
  }).filter(function(item) {
    const row = item.row;
    return String(row[1] || "") === tenantName &&
      String(row[2] || "") === String(payment[1] || "") &&
      tenantPaymentDateKey_(row[0]) === tenantPaymentDateKey_(payment[2]) &&
      Number(row[3]) === amount &&
      String(row[5] || "").trim().toLowerCase() !== "paid" &&
      !String(row[6] || "").trim();
  });
  if (matches.length !== 1) {
    throw new Error("This rent record could not be matched uniquely. Ask the landlord to review the Payments list.");
  }

  const reference = "clasten-rent-" + Utilities.getUuid().replace(/-/g, "");
  const transaction = paystackApiRequestWithSecret_(paystackSecret, "/transaction/initialize", "post", {
    email: link.tenantEmail,
    amount: amountKobo,
    currency: "NGN",
    reference: reference,
    callback_url: paystackCallbackUrl_(data),
    metadata: {
      tenantRentPayment: true,
      accountId: link.accountId,
      tenantEmail: link.tenantEmail,
      property: String(payment[1] || ""),
      dueDate: tenantPaymentDateKey_(payment[2])
    }
  });
  if (!transaction || !transaction.authorization_url || transaction.reference !== reference) {
    throw new Error("Paystack did not return a valid rent checkout session.");
  }
  if (String(matches[0].row[5] || "").trim().toLowerCase() === "scheduled") {
    paymentSheet.getRange(matches[0].rowNumber, 6).setValue("Pending");
  }
  tenantPaystackTransactionsSheet_().appendRow([
    reference, link.accountId, link.tenantEmail, tenantName,
    String(payment[1] || ""), tenantPaymentDateKey_(payment[2]),
    amountKobo, "initialized", new Date(), ""
  ]);
  return { ok: true, authorizationUrl: transaction.authorization_url, reference: reference };
}

function verifyTenantRentPayment_(data) {
  const link = verifyTenantPortalToken_(data.token);
  const reference = String(data.reference || "").trim();
  return verifyTenantRentPaymentForAccount_(link.accountId, link.tenantEmail, reference);
}

function verifyTenantRentPaymentForAccount_(accountId, tenantEmail, reference) {
  const link = {
    accountId: String(accountId || ""),
    tenantEmail: String(tenantEmail || "").trim().toLowerCase()
  };
  if (!/^clasten-rent-[A-Za-z0-9_-]{10,100}$/.test(reference)) {
    throw new Error("The rent payment reference is invalid.");
  }
  const pending = tenantPaystackTransactionByReference_(reference);
  if (!pending || String(pending.row[1]) !== link.accountId ||
      String(pending.row[2]).trim().toLowerCase() !== link.tenantEmail) {
    throw new Error("This rent payment could not be matched to this tenant.");
  }
  if (String(pending.row[7]) === "paid") {
    const spreadsheet = workspaceSpreadsheet_(link.accountId);
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const nextPaymentDate = advanceTenantNextRentDate_(
        spreadsheet, link.tenantEmail, String(pending.row[5] || "")
      );
      return { ok: true, paid: true, nextPaymentDate: nextPaymentDate };
    } finally {
      lock.releaseLock();
    }
  }

  const payment = paystackApiRequestWithSecret_(
    configuredAccountPaystackSecret_(link.accountId),
    "/transaction/verify/" + encodeURIComponent(reference),
    "get",
    null
  );
  let metadata = payment && payment.metadata || {};
  if (typeof metadata === "string") {
    try { metadata = JSON.parse(metadata); }
    catch (_) { throw new Error("Paystack returned invalid rent payment details."); }
  }
  if (!payment || payment.status !== "success" ||
      String(payment.reference || "") !== reference ||
      String(payment.currency || "") !== "NGN" ||
      Number(payment.amount) !== Number(pending.row[6]) ||
      String(payment.customer && payment.customer.email || "").trim().toLowerCase() !== link.tenantEmail ||
      metadata.tenantRentPayment !== true ||
      String(metadata.accountId || "") !== link.accountId ||
      String(metadata.tenantEmail || "").trim().toLowerCase() !== link.tenantEmail ||
      String(metadata.property || "") !== String(pending.row[4] || "") ||
      String(metadata.dueDate || "") !== String(pending.row[5] || "")) {
    throw new Error("Paystack has not confirmed this rent payment.");
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const latest = tenantPaystackTransactionByReference_(reference);
    if (!latest || String(latest.row[1]) !== link.accountId ||
        String(latest.row[2]).trim().toLowerCase() !== link.tenantEmail) {
      throw new Error("This rent payment could not be matched to this tenant.");
    }
    const spreadsheet = workspaceSpreadsheet_(link.accountId);
    if (String(latest.row[7]) === "paid") {
      const nextPaymentDate = advanceTenantNextRentDate_(
        spreadsheet, link.tenantEmail, String(latest.row[5] || "")
      );
      return { ok: true, paid: true, nextPaymentDate: nextPaymentDate };
    }
    const paymentSheet = workspaceSheet_(spreadsheet, "Payments", [
      "Date", "Tenant", "Property", "Amount (NGN)", "Method", "Status", "Reference"
    ]);
    const rows = paymentSheet.getLastRow() < 2
      ? []
      : paymentSheet.getRange(2, 1, paymentSheet.getLastRow() - 1, 7).getValues();
    const matches = rows.map(function(row, index) {
      return { row: row, rowNumber: index + 2 };
    }).filter(function(item) {
      const row = item.row;
      return String(row[1] || "") === String(latest.row[3]) &&
        String(row[2] || "") === String(latest.row[4]) &&
        tenantPaymentDateKey_(row[0]) === String(latest.row[5]) &&
        Math.round(Number(row[3]) * 100) === Number(latest.row[6]);
    });
    if (matches.length !== 1) {
      throw new Error("The landlord's rent record changed during checkout. Contact the landlord before trying again.");
    }
    const paymentRow = matches[0];
    if (String(paymentRow.row[5] || "").trim().toLowerCase() === "paid") {
      if (String(paymentRow.row[6] || "") === reference) {
        const nextPaymentDate = advanceTenantNextRentDate_(
          spreadsheet, link.tenantEmail, String(latest.row[5] || "")
        );
        latest.sheet.getRange(latest.rowNumber, 8, 1, 3)
          .setValues([["paid", latest.row[8], new Date()]]);
        return { ok: true, paid: true, nextPaymentDate: nextPaymentDate };
      }
      throw new Error("The rent record has already been marked paid using another method.");
    }
    const paidAt = new Date();
    paymentSheet.getRange(paymentRow.rowNumber, 1, 1, 7).setValues([[
      paidAt, paymentRow.row[1], paymentRow.row[2], paymentRow.row[3],
      "Paystack", "Paid", reference
    ]]);
    const nextPaymentDate = advanceTenantNextRentDate_(
      spreadsheet, link.tenantEmail, String(latest.row[5] || "")
    );
    latest.sheet.getRange(latest.rowNumber, 8, 1, 3)
      .setValues([["paid", latest.row[8], paidAt]]);
    return { ok: true, paid: true, nextPaymentDate: nextPaymentDate };
  } finally {
    lock.releaseLock();
  }
}

function loadTenantPortal_(data) {
  const link = verifyTenantPortalToken_(data.token);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    return Object.assign({ ok: true }, tenantPortalWorkspace_(link));
  } finally {
    lock.releaseLock();
  }
}

function tenantSheetRowForEmail_(spreadsheet, email) {
  const headers = [
    "Tenant name", "Email", "Phone", "Property", "Unit", "Lease status",
    "Annual rent (NGN)", "Notes", "Next payment date"
  ];
  const sheet = workspaceSheet_(spreadsheet, "Tenants", headers);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) throw new Error("This tenant profile is no longer available.");
  const rows = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  const matches = [];
  rows.forEach(function(row, index) {
    if (String(row[1] || "").trim().toLowerCase() === email) {
      matches.push({ row: row, rowNumber: index + 2 });
    }
  });
  if (matches.length !== 1) throw new Error("This tenant profile is no longer available.");
  return { sheet: sheet, row: matches[0].row, rowNumber: matches[0].rowNumber };
}

function tenantNameIsUnique_(target, tenantName) {
  if (!tenantName || target.sheet.getLastRow() < 2) return false;
  return target.sheet.getRange(2, 1, target.sheet.getLastRow() - 1, 1)
    .getValues()
    .filter(function(row) { return String(row[0] || "") === tenantName; })
    .length === 1;
}

function loadTenantMaintenance_(data) {
  const link = verifyTenantPortalToken_(data.token);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const spreadsheet = workspaceSpreadsheet_(link.accountId);
    const target = tenantSheetRowForEmail_(spreadsheet, link.tenantEmail);
    const tenantName = String(target.row[0] || "");
    if (!tenantNameIsUnique_(target, tenantName)) {
      throw new Error("This tenant portal is unavailable. Ask your landlord to check the tenant profile.");
    }
    const maintenance = workspaceSheetRows_(spreadsheet, "Maintenance", [
      "Request", "Property", "Priority", "Tenant", "Status", "Submitted", "Details"
    ]).map(function(request) {
      return request.slice(0, 7);
    }).filter(function(request) {
      return String(request[3] || "") === tenantName;
    }).slice(-500);
    const documents = workspaceDocuments_(spreadsheet).filter(function(document) {
      return String(document[6] || "").trim().toLowerCase() === link.tenantEmail;
    }).slice(-500);
    return { ok: true, maintenance: maintenance, documents: documents };
  } finally {
    lock.releaseLock();
  }
}

function updateTenantPortalProfile_(data) {
  const link = verifyTenantPortalToken_(data.token);
  const phone = String(data.phone || "").trim();
  if (phone.length > 50) throw new Error("Enter a phone number no longer than 50 characters.");
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const target = tenantSheetRowForEmail_(workspaceSpreadsheet_(link.accountId), link.tenantEmail);
    target.sheet.getRange(target.rowNumber, 3).setValue(workspaceCellValue_(phone));
    return { ok: true, phone: phone };
  } finally {
    lock.releaseLock();
  }
}

function submitTenantMaintenance_(data) {
  const link = verifyTenantPortalToken_(data.token);
  const title = String(data.title || "").trim();
  const details = String(data.details || "").trim();
  if (!title || title.length > 200 || details.length > 2000) {
    throw new Error("Enter a request title and details no longer than 2,000 characters.");
  }
  const landlord = userById_(link.accountId);
  if (!landlord) throw new Error("The landlord account for this portal is no longer available.");
  const landlordUser = publicUser_(landlord.row);
  let requestRecord;
  let tenantEmail = "";
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const spreadsheet = workspaceSpreadsheet_(link.accountId);
    const target = tenantSheetRowForEmail_(spreadsheet, link.tenantEmail);
    const tenantName = String(target.row[0] || "");
    if (!tenantNameIsUnique_(target, tenantName)) {
      throw new Error("This tenant portal is unavailable. Ask your landlord to check the tenant profile.");
    }
    const propertyName = String(target.row[3] || "");
    const date = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
    const record = [title, propertyName, "Normal", tenantName, "Pending", date, details]
      .map(workspaceCellValue_);
    const sheet = workspaceSheet_(spreadsheet, "Maintenance", [
      "Request", "Property", "Priority", "Tenant", "Status", "Submitted", "Details"
    ]);
    sheet.appendRow(record);
    requestRecord = record;
    tenantEmail = String(target.row[1] || "").trim().toLowerCase();
  } finally {
    lock.releaseLock();
  }

  const warnings = [];
  const subjectTitle = String(requestRecord[0] || "").replace(/[\r\n]+/g, " ").slice(0, 120);
  const subject = "Clasten Homes maintenance request: " + subjectTitle;
  const body = "A maintenance request was submitted in Clasten Homes.\n\n" +
    "Tenant: " + requestRecord[3] +
    "\nProperty: " + requestRecord[1] +
    "\nRequest: " + requestRecord[0] +
    "\nStatus: " + requestRecord[4] +
    "\nSubmitted: " + requestRecord[5] +
    "\n\nDetails:\n" + requestRecord[6];
  if (landlordUser.email) {
    sendEmailSafely_(landlordUser.email, subject, body, warnings);
  } else {
    warnings.push("The landlord account has no email address for maintenance notifications.");
  }
  if (!tenantEmail) {
    warnings.push("The tenant profile has no email address for maintenance notifications.");
  } else if (tenantEmail !== String(landlordUser.email || "").trim().toLowerCase()) {
    sendEmailSafely_(tenantEmail, "Copy of your Clasten Homes maintenance request", body, warnings);
  }
  return { ok: true, request: requestRecord, notificationWarnings: warnings };
}

function enforceQuota_(metricLabel, current, limit, existing) {
  if (limit !== null && current > limit && current > existing) {
    throw new Error(
      "Your plan allows up to " + limit + " " + metricLabel +
      ". Remove some items or change your plan before saving."
    );
  }
}

function enforceWorkspacePlanLimits_(user, workspace, existingWorkspace) {
  if (user.subscription.status === "trial") return;
  if (user.subscription.status !== "active") return;

  const planKey = String(user.subscription.plan || "");
  const planLimits = configuredPlanLimits_(scriptProperties_(), planKey);
  const accountType = normalizeAccountType_(user.accountType);
  const limits = planLimits[accountType];
  if (accountType === "real_estate_agent") {
    const listings = workspaceRecords_(workspace, "listings", 10000);
    const activeListings = listings.filter(function(record) {
      if (!Array.isArray(record)) throw new Error("A listing record is invalid.");
      const status = String(record[5] || "").trim().toLowerCase();
      return status !== "sold" && status !== "rented";
    }).length;
    const leads = workspaceRecords_(workspace, "leads", 10000);
    const existingListings = Array.isArray(existingWorkspace.listings) ? existingWorkspace.listings : [];
    const existingActiveListings = existingListings.filter(function(record) {
      const status = Array.isArray(record) ? String(record[5] || "").trim().toLowerCase() : "";
      return status !== "sold" && status !== "rented";
    }).length;
    const existingLeads = Array.isArray(existingWorkspace.leads) ? existingWorkspace.leads.length : 0;
    enforceQuota_("active listings", activeListings, limits.listings, existingActiveListings);
    enforceQuota_("leads", leads.length, limits.leads, existingLeads);
    return;
  }

  const properties = workspaceRecords_(workspace, "properties", 5000);
  const existingProperties = Array.isArray(existingWorkspace.properties) ? existingWorkspace.properties : [];
  let totalUnits = 0;
  properties.forEach(function(record) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new Error("A property record is invalid.");
    }
    const units = Number(record.units);
    if (!Number.isFinite(units) || units < 0) {
      throw new Error("Property unit counts must be valid non-negative numbers.");
    }
    totalUnits += units;
  });
  const existingUnits = existingProperties.reduce(function(total, property) {
    if (!property || typeof property !== "object" || Array.isArray(property)) {
      throw new Error("A saved property record is invalid.");
    }
    const units = Number(property.units || 0);
    if (!Number.isFinite(units) || units < 0) {
      throw new Error("Saved property unit counts must be valid non-negative numbers.");
    }
    return total + units;
  }, 0);
  enforceQuota_("properties", properties.length, limits.properties, existingProperties.length);
  enforceQuota_("units", totalUnits, limits.units, existingUnits);
}

function uploadWorkspaceDocument_(data) {
  const session = verifySession_(data);
  requireWorkspaceWriteAccess_(session);
  if (session.user.accountType === "real_estate_agent") {
    throw new Error("Document uploads are not available in the Real Estate Agent workspace.");
  }
  return storeWorkspaceFile_(session, data, "document");
}

function uploadPropertyImage_(data) {
  const session = verifySession_(data);
  requireWorkspaceWriteAccess_(session);
  if (session.user.accountType === "real_estate_agent") {
    throw new Error("Property image uploads are not available in the Real Estate Agent workspace.");
  }
  return storeWorkspaceFile_(session, data, "image");
}

function workspaceUploadMimeType_(fileName, mimeType) {
  let provided = String(mimeType || "").trim().toLowerCase();
  if (provided === "image/jpg" || provided === "image/pjpeg") provided = "image/jpeg";
  if (provided && provided !== "application/octet-stream") return provided;
  const extension = String(fileName || "").split(".").pop().toLowerCase();
  return ({
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    odt: "application/vnd.oasis.opendocument.text",
    rtf: "application/rtf",
    txt: "text/plain"
  })[extension] || provided || "application/octet-stream";
}

function workspaceImageBytesMatchMimeType_(bytes, mimeType) {
  const byte = function(index) { return bytes[index] & 0xff; };
  if (mimeType === "image/jpeg") return bytes.length >= 3 && byte(0) === 0xff && byte(1) === 0xd8 && byte(2) === 0xff;
  if (mimeType === "image/png") return bytes.length >= 8 &&
    [137, 80, 78, 71, 13, 10, 26, 10].every(function(value, index) { return byte(index) === value; });
  if (mimeType === "image/gif") return bytes.length >= 6 &&
    (String.fromCharCode.apply(null, bytes.slice(0, 6)) === "GIF89a" ||
     String.fromCharCode.apply(null, bytes.slice(0, 6)) === "GIF87a");
  if (mimeType === "image/webp") return bytes.length >= 12 &&
    String.fromCharCode.apply(null, bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode.apply(null, bytes.slice(8, 12)) === "WEBP";
  return false;
}

function storeWorkspaceFile_(session, data, fileType) {
  const fileName = String(data.fileName || "")
    .replace(/[\\/\u0000-\u001f]/g, "_")
    .trim();
  const mimeType = workspaceUploadMimeType_(fileName, data.mimeType);
  const encoded = String(data.fileData || "");
  const maxEncodedLength = Math.ceil(MAX_DOCUMENT_UPLOAD_BYTES / 3) * 4;
  if (!fileName || fileName.length > 255) {
    throw new Error("Choose a document with a valid file name.");
  }
  if (!/^[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+$/.test(mimeType) || mimeType.length > 128) {
    throw new Error("The selected document has an invalid file type.");
  }
  if (fileType === "image" && !/^image\/(jpeg|png|gif|webp)$/.test(mimeType)) {
    throw new Error("Choose a JPEG, PNG, GIF, or WebP property image.");
  }
  if (!encoded || encoded.length > maxEncodedLength || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error("The selected document is empty, invalid, or larger than 5 MB.");
  }
  let bytes;
  try {
    bytes = Utilities.base64Decode(encoded);
  } catch (_) {
    throw new Error("The selected document could not be decoded.");
  }
  if (!bytes.length || bytes.length > MAX_DOCUMENT_UPLOAD_BYTES) {
    throw new Error("The selected document is empty or larger than 5 MB.");
  }
  if (fileType === "image" && !workspaceImageBytesMatchMimeType_(bytes, mimeType)) {
    throw new Error("The selected image contents do not match its file type. Choose a valid JPEG, PNG, GIF, or WebP image.");
  }
  if (!session.user.email) throw new Error("Your account email is missing. Update your account before uploading documents.");

  const properties = scriptProperties_();
  const folderKey = "KEYFLOW_DOCUMENTS_FOLDER_" + session.user.id;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  let folder;
  try {
    const existingFolderId = properties.getProperty(folderKey);
    folder = existingFolderId
      ? DriveApp.getFolderById(existingFolderId)
      : DriveApp.createFolder("Clasten Homes documents - " + session.user.id);
    if (!existingFolderId) properties.setProperty(folderKey, folder.getId());
  } finally {
    lock.releaseLock();
  }

  const file = folder.createFile(Utilities.newBlob(bytes, mimeType, fileName));
  const ownerEmail = String(Session.getEffectiveUser().getEmail() || "").trim().toLowerCase();
  if (session.user.email.toLowerCase() !== ownerEmail) {
    try {
      file.addViewer(session.user.email);
    } catch (error) {
      file.setTrashed(true);
      throw new Error("The document was uploaded but could not be shared with your account: " +
        (error.message || "check that your account email can access Google Drive."));
    }
  }
  return {
    ok: true,
    fileUrl: fileType === "image"
      ? "https://drive.google.com/thumbnail?id=" + encodeURIComponent(file.getId()) + "&sz=w1200"
      : file.getUrl(),
    fileName: file.getName(),
    size: file.getSize()
  };
}

function sendTenantReminder_(data) {
  const session = verifySession_(data);
  requireWorkspaceWriteAccess_(session);
  if (session.user.accountType !== "landlord") {
    throw new Error("Rent and lease reminders are available in the Landlord workspace.");
  }
  const reminderType = String(data.reminderType || "");
  const recordIndex = Number(data.recordIndex);
  if (!Number.isSafeInteger(recordIndex) || recordIndex < 0 ||
      ["rent", "renewal"].indexOf(reminderType) === -1) {
    throw new Error("The selected reminder is invalid.");
  }

  const workspace = readWorkspace_(workspaceSpreadsheet_(session.user.id));
  let tenantName;
  let propertyName;
  let subject;
  let body;
  if (reminderType === "rent") {
    const payment = workspace.payments[recordIndex];
    if (!payment || String(payment[5] || "").toLowerCase() === "paid") {
      throw new Error("This payment is unavailable or has already been paid.");
    }
    const tenant = workspace.tenants.filter(function(record) {
      return String(record[0] || "") === String(payment[0] || "");
    })[0];
    if (!tenant || !isValidEmail_(String(tenant[1] || ""))) {
      throw new Error("The tenant does not have a valid email address on file.");
    }
    tenantName = String(tenant[0]);
    propertyName = String(payment[1] || "");
    const dueDate = formatWorkspaceDate_(payment[2]);
    const amount = String(payment[3] || "0");
    const overdue = String(payment[5] || "").toLowerCase() === "overdue" ||
      (payment[2] && new Date(payment[2]).getTime() < new Date(new Date().toDateString()).getTime());
    subject = overdue ? "Overdue rent payment reminder" : "Rent payment reminder";
    body = "Hello " + tenantName + ",\n\n" +
      (overdue ? "Our records show that the following rent payment is overdue." :
        "This is a reminder about the upcoming rent payment.") +
      "\n\nProperty: " + propertyName +
      "\nAmount: NGN " + amount +
      "\nDue date: " + dueDate +
      "\n\nPlease contact your landlord if you have already made this payment or have any questions.";
    MailApp.sendEmail({ to: tenant[1], subject: subject, body: body });
    return { ok: true };
  }

  const lease = workspace.leases[recordIndex];
  if (!lease || String(lease[5] || "").toLowerCase() === "ended") {
    throw new Error("This lease is unavailable or has ended.");
  }
  const endDate = new Date(lease[3]);
  const daysUntilEnd = Math.ceil((endDate.getTime() - new Date(new Date().toDateString()).getTime()) / 86400000);
  if (!Number.isFinite(endDate.getTime()) || daysUntilEnd < 0 || daysUntilEnd > 90) {
    throw new Error("Renewal reminders are available for leases ending within the next 90 days.");
  }
  const leaseTenant = workspace.tenants.filter(function(record) {
    return String(record[0] || "") === String(lease[0] || "");
  })[0];
  if (!leaseTenant || !isValidEmail_(String(leaseTenant[1] || ""))) {
    throw new Error("The tenant does not have a valid email address on file.");
  }
  tenantName = String(leaseTenant[0]);
  propertyName = String(lease[1] || "");
  subject = "Lease renewal reminder";
  body = "Hello " + tenantName + ",\n\n" +
    "Your lease for " + propertyName + " is scheduled to end on " + formatWorkspaceDate_(lease[3]) +
    ". Please contact your landlord to discuss renewal or next steps.\n\nThank you.";
  MailApp.sendEmail({ to: leaseTenant[1], subject: subject, body: body });
  return { ok: true };
}

function workspaceDriveFileId_(fileUrl) {
  const url = String(fileUrl || "").trim();
  if (!/^https:\/\/drive\.google\.com\//i.test(url)) {
    throw new Error("Tenant sharing is available only for files uploaded to your private Clasten Homes Drive folder.");
  }
  const pathMatch = url.match(/\/file\/d\/([A-Za-z0-9_-]+)/i);
  const queryMatch = url.match(/[?&]id=([A-Za-z0-9_-]+)/i);
  const fileId = pathMatch ? pathMatch[1] : queryMatch ? queryMatch[1] : "";
  if (!fileId) {
    throw new Error("The selected document does not have a valid Google Drive file link.");
  }
  return fileId;
}

function workspaceTenantDocumentShares_(workspace) {
  const tenants = workspaceRecords_(workspace, "tenants", 10000);
  const documents = workspaceRecords_(workspace, "documents", 10000);
  const shares = {};
  documents.forEach(function(record) {
    if (!Array.isArray(record) || record.length < 6) {
      throw new Error("A document record is invalid.");
    }
    const email = String(record[6] || "").trim().toLowerCase();
    if (!email) return;
    if (!isValidEmail_(email)) {
      throw new Error("Choose a tenant with a valid email address before sharing a document.");
    }
    const tenantMatches = tenants.filter(function(tenant) {
      return Array.isArray(tenant) &&
        String(tenant[1] || "").trim().toLowerCase() === email;
    });
    if (tenantMatches.length !== 1) {
      throw new Error("A shared document must belong to exactly one current tenant email.");
    }
    const fileId = workspaceDriveFileId_(record[4]);
    shares[fileId + "|" + email] = { fileId: fileId, email: email };
  });
  return shares;
}

function workspaceDriveFileForTenantShare_(userId, fileId) {
  const folderId = scriptProperties_().getProperty("KEYFLOW_DOCUMENTS_FOLDER_" + userId);
  if (!folderId) {
    throw new Error("The document is not in this account's private Clasten Homes Drive folder.");
  }
  const file = DriveApp.getFileById(fileId);
  const parents = file.getParents();
  let belongsToWorkspace = false;
  while (parents.hasNext()) {
    if (parents.next().getId() === folderId) belongsToWorkspace = true;
  }
  if (!belongsToWorkspace) {
    throw new Error("Tenant sharing is available only for files uploaded to this account's private Clasten Homes Drive folder.");
  }
  return file;
}

function workspaceDriveFileHasAccess_(file, email) {
  const users = file.getViewers().concat(file.getEditors());
  return users.some(function(user) {
    return String(user.getEmail() || "").trim().toLowerCase() === email;
  });
}

function applyTenantDocumentShares_(userId, previousWorkspace, nextWorkspace) {
  const previous = workspaceTenantDocumentShares_(previousWorkspace);
  const desired = workspaceTenantDocumentShares_(nextWorkspace);
  const additions = Object.keys(desired).filter(function(key) { return !previous[key]; });
  const removals = Object.keys(previous).filter(function(key) { return !desired[key]; });
  if (!additions.length && !removals.length) return { rollback: function() { return []; } };

  const files = {};
  additions.concat(removals).forEach(function(key) {
    const entry = desired[key] || previous[key];
    files[key] = workspaceDriveFileForTenantShare_(userId, entry.fileId);
  });
  const ownerEmail = String(Session.getEffectiveUser().getEmail() || "").trim().toLowerCase();
  const changes = [];
  const rollback = function() {
    const errors = [];
    for (let index = changes.length - 1; index >= 0; index -= 1) {
      const change = changes[index];
      try {
        if (change.undo === "remove") change.file.removeViewer(change.email);
        else change.file.addViewer(change.email);
      } catch (error) {
        errors.push(error.message || "A Drive permission could not be restored.");
      }
    }
    return errors;
  };
  try {
    additions.forEach(function(key) {
      const entry = desired[key];
      if (entry.email === ownerEmail || workspaceDriveFileHasAccess_(files[key], entry.email)) return;
      files[key].addViewer(entry.email);
      changes.push({ file: files[key], email: entry.email, undo: "remove" });
    });
    removals.forEach(function(key) {
      const entry = previous[key];
      if (entry.email === ownerEmail || !files[key].getViewers().some(function(user) {
        return String(user.getEmail() || "").trim().toLowerCase() === entry.email;
      })) return;
      files[key].removeViewer(entry.email);
      changes.push({ file: files[key], email: entry.email, undo: "add" });
    });
  } catch (error) {
    const rollbackErrors = rollback();
    const rollbackMessage = rollbackErrors.length
      ? " Drive access rollback also failed: " + rollbackErrors.join(" ")
      : "";
    throw new Error("Could not update tenant document access. Workspace changes were not saved. " +
      (error.message || "Check the selected tenant's Drive access.") + rollbackMessage);
  }
  return { rollback: rollback };
}

function maintenanceStatusNotifications_(previousRecords, nextRecords, tenantRecords) {
  const previousByIdentity = new Map();
  function identity(record) {
    return JSON.stringify(record.slice(0, 2).concat(record.slice(3, 4)).map(function(value) {
      return String(value || "").trim();
    }));
  }
  previousRecords.forEach(function(record) {
    const key = identity(record);
    if (!previousByIdentity.has(key)) previousByIdentity.set(key, []);
    previousByIdentity.get(key).push(record);
  });

  const result = { updates: [], warnings: [] };
  nextRecords.forEach(function(record) {
    const status = String(record[4] || "").trim().toLowerCase().replace(/[\s_-]+/g, " ");
    const statusLabel = status === "in progress" ? "In progress" : status === "resolved" ? "Resolved" : "";
    if (!statusLabel) return;

    const matchesByIdentity = previousByIdentity.get(identity(record)) || [];
    const previousRecord = matchesByIdentity.shift();
    if (!previousRecord ||
        String(previousRecord[4] || "").trim().toLowerCase().replace(/[\s_-]+/g, " ") === status) return;

    const tenantName = String(record[3] || "").trim();
    const matchingTenants = tenantRecords.filter(function(tenant) {
      return String(tenant[0] || "").trim().toLowerCase() === tenantName.toLowerCase();
    });
    if (matchingTenants.length !== 1) {
      result.warnings.push(matchingTenants.length
        ? "The tenant profile for " + tenantName + " is ambiguous; its maintenance email was not sent."
        : "The tenant profile for " + tenantName + " was not found; its maintenance email was not sent.");
      return;
    }

    const email = String(matchingTenants[0][1] || "").trim().toLowerCase();
    if (!isValidEmail_(email)) {
      result.warnings.push("The tenant profile for " + tenantName + " has no valid email address.");
      return;
    }
    result.updates.push({ record: record, email: email, status: statusLabel });
  });
  return result;
}

function sendMaintenanceStatusEmails_(notifications) {
  notifications.updates.forEach(function(update) {
    const record = update.record;
    const title = String(record[0] || "Maintenance request").replace(/[\r\n]+/g, " ").slice(0, 100);
    const subject = "Your maintenance request is " + update.status.toLowerCase() + ": " + title;
    const body = "Hello " + String(record[3] || "there") + ",\n\n" +
      "The status of your Clasten Homes maintenance request has been updated.\n\n" +
      "Request: " + record[0] +
      "\nProperty: " + record[1] +
      "\nStatus: " + update.status +
      "\nSubmitted: " + formatWorkspaceDate_(record[5]) +
      "\n\nDetails:\n" + record[6] +
      "\n\nClasten Homes";
    sendEmailSafely_(update.email, subject, body, notifications.warnings);
  });
}

function preserveVerifiedTenantRentPayments_(spreadsheet, accountId, payments, tenants) {
  const transactionSheet = tenantPaystackTransactionsSheet_();
  const lastRow = transactionSheet.getLastRow();
  const existingWorkspace = readWorkspace_(spreadsheet);
  const existingPayments = existingWorkspace.payments;
  const transactions = lastRow < 2
    ? []
    : transactionSheet.getRange(
      2, 1, lastRow - 1, TENANT_PAYSTACK_TRANSACTION_HEADERS.length
    ).getValues();
  transactions.forEach(function(transaction) {
    if (String(transaction[1] || "") !== String(accountId) ||
        String(transaction[7] || "").trim().toLowerCase() !== "paid") return;
    const currentTenant = existingWorkspace.tenants.find(function(tenant) {
      return String(tenant[1] || "").trim().toLowerCase() ===
        String(transaction[2] || "").trim().toLowerCase();
    });
    const incomingTenant = tenants.find(function(tenant) {
      return String(tenant[1] || "").trim().toLowerCase() ===
        String(transaction[2] || "").trim().toLowerCase();
    });
    if (currentTenant && incomingTenant &&
        tenantPaymentDateKey_(incomingTenant[8]) === String(transaction[5] || "") &&
        tenantPaymentDateKey_(currentTenant[6]) !== String(transaction[5] || "")) {
      incomingTenant[8] = currentTenant[6];
    }
    const reference = String(transaction[0] || "");
    const authoritative = existingPayments.find(function(payment) {
      return String(payment[6] || "") === reference &&
        String(payment[5] || "").trim().toLowerCase() === "paid";
    });
    const paymentRow = authoritative
      ? [authoritative[2], authoritative[0], authoritative[1], authoritative[3],
        authoritative[4], authoritative[5], authoritative[6]]
      : [transaction[9] || transaction[8], transaction[3], transaction[4],
        Number(transaction[6]) / 100, "Paystack", "Paid", reference];
    const matchingIndices = payments.map(function(payment, index) {
      return { payment: payment, index: index };
    }).filter(function(entry) {
      const payment = entry.payment;
      return String(payment[1] || "") === String(transaction[3] || "") &&
        String(payment[2] || "") === String(transaction[4] || "") &&
        tenantPaymentDateKey_(payment[0]) === String(transaction[5] || "");
    });
    const exactMatches = matchingIndices.filter(function(entry) {
      return Math.round(Number(entry.payment[3]) * 100) === Number(transaction[6]);
    });
    const target = exactMatches.length === 1
      ? exactMatches[0]
      : matchingIndices.length === 1 ? matchingIndices[0] : null;
    const existingReferenceIndex = payments.findIndex(function(payment) {
      return String(payment[6] || "") === reference;
    });
    if (existingReferenceIndex !== -1) {
      payments[existingReferenceIndex] = paymentRow;
    } else if (target) {
      payments[target.index] = paymentRow;
    } else {
      payments.push(paymentRow);
    }
    if (currentTenant) {
      const nextDate = tenantPaymentDateKey_(currentTenant[6]);
      const scheduledPayment = existingPayments.find(function(payment) {
        return String(payment[0] || "") === String(currentTenant[0] || "") &&
          String(payment[1] || "") === String(currentTenant[2] || "") &&
          tenantPaymentDateKey_(payment[2]) === nextDate &&
          String(payment[4] || "").trim().toLowerCase() === "paystack";
      });
      if (scheduledPayment) {
        const scheduledRow = [
          scheduledPayment[2], scheduledPayment[0], scheduledPayment[1],
          scheduledPayment[3], scheduledPayment[4], scheduledPayment[5], scheduledPayment[6]
        ];
        const scheduledIndex = payments.findIndex(function(payment) {
          return String(payment[1] || "") === String(currentTenant[0] || "") &&
            String(payment[2] || "") === String(currentTenant[2] || "") &&
            tenantPaymentDateKey_(payment[0]) === nextDate;
        });
        if (scheduledIndex === -1) payments.push(scheduledRow);
        else payments[scheduledIndex] = scheduledRow;
      }
    }
  });
  const transferGroups = {};
  existingWorkspace.rentTransferReviews.forEach(function(review) {
    const status = String(review[9] || "").trim().toLowerCase();
    if (["approved", "pending review", "incomplete"].indexOf(status) === -1) return;
    const key = [
      String(review[1] || "").trim().toLowerCase(),
      String(review[3] || ""),
      tenantPaymentDateKey_(review[4])
    ].join("|");
    if (!transferGroups[key]) transferGroups[key] = {
      tenantEmail: String(review[1] || "").trim().toLowerCase(),
      tenantName: String(review[2] || ""),
      property: String(review[3] || ""),
      dueDate: tenantPaymentDateKey_(review[4]),
      approved: 0,
      pending: false
    };
    if (status === "approved") transferGroups[key].approved += Number(review[5] || 0);
    else if (status === "pending review") transferGroups[key].pending = true;
  });
  Object.keys(transferGroups).forEach(function(key) {
    const group = transferGroups[key];
    const currentPayment = existingPayments.find(function(payment) {
      return String(payment[0] || "") === group.tenantName &&
        String(payment[1] || "") === group.property &&
        tenantPaymentDateKey_(payment[2]) === group.dueDate;
    });
    const tenant = tenants.find(function(record) {
      return String(record[1] || "").trim().toLowerCase() === group.tenantEmail;
    });
    const currentTenant = existingWorkspace.tenants.find(function(record) {
      return String(record[1] || "").trim().toLowerCase() === group.tenantEmail;
    });
    const amount = Number(currentPayment && currentPayment[3] ||
      tenant && tenant[5] || currentTenant && currentTenant[5]);
    if (!Number.isFinite(amount) || amount <= 0) return;
    const paidByOtherMethod = currentPayment &&
      String(currentPayment[5] || "").trim().toLowerCase() === "paid" &&
      String(currentPayment[4] || "").trim().toLowerCase() !== "bank transfer";
    const status = paidByOtherMethod ? currentPayment[5]
      : group.approved >= amount - 0.005
        ? "Paid"
        : group.approved > 0 ? "Partially paid"
          : group.pending ? "Pending review" : "Pending";
    const row = currentPayment && paidByOtherMethod
      ? [currentPayment[2], currentPayment[0], currentPayment[1], currentPayment[3],
        currentPayment[4], currentPayment[5], currentPayment[6]]
      : currentPayment
      ? [currentPayment[2], currentPayment[0], currentPayment[1], currentPayment[3],
        "Bank transfer", status, currentPayment[6]]
      : [group.dueDate, group.tenantName, group.property, amount, "Bank transfer", status, ""];
    const matches = payments.map(function(payment, index) {
      return { payment: payment, index: index };
    }).filter(function(entry) {
      return String(entry.payment[0] || "") === group.tenantName &&
        String(entry.payment[1] || "") === group.property &&
        tenantPaymentDateKey_(entry.payment[2]) === group.dueDate;
    });
    if (matches.length > 1) {
      throw new Error("A rent installment with bank transfer receipts has duplicate payment records.");
    }
    if (matches.length === 1) payments[matches[0].index] = row;
    else payments.push(row);
  });
  return { payments: payments, tenants: tenants };
}

function saveWorkspace_(data) {
  const session = verifySession_(data);
  requireWorkspaceWriteAccess_(session);
  const serialized = String(data.workspace || "");
  if (!serialized || serialized.length > 5000000) {
    throw new Error("Workspace data is missing or exceeds the save limit.");
  }
  let workspace;
  try { workspace = JSON.parse(serialized); }
  catch (_) { throw new Error("Workspace data could not be read."); }
  if (!workspace || typeof workspace !== "object" || Array.isArray(workspace)) {
    throw new Error("Workspace data must be an object.");
  }
  if (session.user.accountType === "real_estate_agent") {
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const spreadsheet = workspaceSpreadsheet_(session.user.id);
      enforceWorkspacePlanLimits_(
        session.user, workspace, readRealEstateWorkspace_(spreadsheet)
      );
      saveRealEstateWorkspace_(spreadsheet, workspace);
    } finally {
      lock.releaseLock();
    }
    return { ok: true, savedAt: new Date().toISOString() };
  }

  const properties = workspaceRecords_(workspace, "properties", 5000).map(function(record) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      throw new Error("A property record is invalid.");
    }
    return [record.name, record.address, record.units, record.occupied, record.rent, record.image, record.notes]
      .map(workspaceCellValue_);
  });
  const tenants = workspaceRecords_(workspace, "tenants", 10000).map(function(record) {
    if (!Array.isArray(record) || record.length < 8) throw new Error("A tenant record is invalid.");
    return [record[0], record[1], record[7], record[2], record[3], record[4], record[5], "", record[6]]
      .map(workspaceCellValue_);
  });
  const leases = workspaceRecords_(workspace, "leases", 10000).map(function(record) {
    if (!Array.isArray(record) || record.length < 6) throw new Error("A lease record is invalid.");
    return [record[0], record[1], record[2], record[3], record[4], "", record[5]]
      .map(workspaceCellValue_);
  });
  let payments = workspaceRecords_(workspace, "payments", 20000).map(function(record) {
    if (!Array.isArray(record) || record.length < 6) throw new Error("A payment record is invalid.");
    return [record[2], record[0], record[1], record[3], record[4], record[5], record[6] || ""]
      .map(workspaceCellValue_);
  });
  const maintenance = workspaceRecords_(workspace, "maintenance", 10000).map(function(record) {
    if (!Array.isArray(record) || record.length < 7) throw new Error("A maintenance record is invalid.");
    return record.slice(0, 7).map(workspaceCellValue_);
  });
  const documents = workspaceRecords_(workspace, "documents", 10000).map(function(record) {
    if (!Array.isArray(record) || record.length < 6) throw new Error("A document record is invalid.");
    if (session.user.accountType !== "landlord" && record[6]) {
      throw new Error("Tenant document sharing is available only in the Landlord workspace.");
    }
    return [
      record[0], "", record[1], record[3], record[4], "", record[2], record[5],
      String(record[6] || "").trim().toLowerCase()
    ]
      .map(workspaceCellValue_);
  });
  const clients = (session.user.accountType === "property_agent"
    ? workspaceRecords_(workspace, "clients", 10000) : []).map(function(record) {
    if (!Array.isArray(record) || record.length < 5) throw new Error("A client record is invalid.");
    return record.slice(0, 5).map(workspaceCellValue_);
  });
  const inspections = (session.user.accountType === "property_agent"
    ? workspaceRecords_(workspace, "inspections", 10000) : []).map(function(record) {
    if (!Array.isArray(record) || record.length < 7) throw new Error("An inspection record is invalid.");
    return record.slice(0, 7).map(workspaceCellValue_);
  });
  const sourceSettings = workspace.settings;
  if (!sourceSettings || typeof sourceSettings !== "object" || Array.isArray(sourceSettings)) {
    throw new Error("Workspace settings are invalid.");
  }
  const settingNames = session.user.accountType === "landlord"
    ? ["business", "owner", "email", "phone", "address", "bankName",
      "bankAccountName", "bankAccountNumber"]
    : ["business", "owner", "email", "phone", "address"];
  const settings = settingNames.map(function(key) {
    return [workspaceCellValue_(key), workspaceCellValue_(sourceSettings[key])];
  });
  const lock = LockService.getScriptLock();
  let maintenanceStatusUpdates = { updates: [], warnings: [] };
  lock.waitLock(10000);
  try {
    const spreadsheet = workspaceSpreadsheet_(session.user.id);
    const existingWorkspace = readWorkspace_(spreadsheet);
    enforceWorkspacePlanLimits_(session.user, workspace, existingWorkspace);
    const preservedRentData = preserveVerifiedTenantRentPayments_(
      spreadsheet, session.user.id, payments, tenants
    );
    payments = preservedRentData.payments;
    tenants = preservedRentData.tenants;
    if (session.user.accountType === "landlord") {
      maintenanceStatusUpdates = maintenanceStatusNotifications_(
        existingWorkspace.maintenance, maintenance, tenants
      );
    }
    const accessChanges = session.user.accountType === "landlord"
      ? applyTenantDocumentShares_(session.user.id, existingWorkspace, workspace)
      : { rollback: function() { return []; } };
    try {
      writeWorkspaceSheet_(spreadsheet, "Properties", [
        "Property name", "Address", "Units", "Occupied units", "Annual rent (NGN)", "Image URL", "Notes"
      ], properties);
      writeWorkspaceSheet_(spreadsheet, "Tenants", [
        "Tenant name", "Email", "Phone", "Property", "Unit", "Lease status", "Annual rent (NGN)", "Notes", "Next payment date"
      ], tenants);
      writeWorkspaceSheet_(spreadsheet, "Leases", [
        "Tenant", "Property", "Start date", "End date", "Annual rent (NGN)", "Deposit (NGN)", "Status"
      ], leases);
      writeWorkspaceSheet_(spreadsheet, "Payments", [
        "Date", "Tenant", "Property", "Amount (NGN)", "Method", "Status", "Reference"
      ], payments);
      writeWorkspaceSheet_(spreadsheet, "Maintenance", [
        "Request", "Property", "Priority", "Tenant", "Status", "Submitted", "Details"
      ], maintenance);
      writeWorkspaceSheet_(spreadsheet, "Documents", [
        "Document name", "Type", "Related property / tenant", "Date", "File URL", "Notes", "Uploaded by", "Size",
        "Share with tenant email"
      ], documents);
      if (session.user.accountType === "property_agent") {
        writeWorkspaceSheet_(spreadsheet, "Clients", [
          "Client name", "Email", "Phone", "Portfolio / Properties", "Notes"
        ], clients);
        writeWorkspaceSheet_(spreadsheet, "Inspections", [
          "Property", "Inspection type", "Date", "Time", "Assigned to", "Status", "Notes"
        ], inspections);
      }
      writeWorkspaceSheet_(spreadsheet, "Settings", ["Setting", "Value"], settings);
    } catch (error) {
      const rollbackErrors = accessChanges.rollback();
      const rollbackMessage = rollbackErrors.length
        ? " Tenant Drive access rollback also failed: " + rollbackErrors.join(" ")
        : "";
      throw new Error((error.message || "Workspace changes could not be saved.") + rollbackMessage);
    }
  } finally {
    lock.releaseLock();
  }
  sendMaintenanceStatusEmails_(maintenanceStatusUpdates);
  return {
    ok: true,
    savedAt: new Date().toISOString(),
    notificationWarnings: maintenanceStatusUpdates.warnings
  };
}

function saveLandlordBankTransferDetails_(data) {
  const session = verifySession_(data);
  requireWorkspaceWriteAccess_(session);
  if (session.user.accountType !== "landlord") {
    throw new Error("Bank transfer details can only be configured in a Landlord workspace.");
  }

  const bankTransferDetails = {
    bankName: String(data.bankName || "").trim(),
    bankAccountName: String(data.bankAccountName || "").trim(),
    bankAccountNumber: String(data.bankAccountNumber || "").trim()
  };
  const hasAnyDetails = bankTransferDetails.bankName ||
    bankTransferDetails.bankAccountName || bankTransferDetails.bankAccountNumber;
  if (hasAnyDetails &&
      (!bankTransferDetails.bankName || !bankTransferDetails.bankAccountName ||
       !bankTransferDetails.bankAccountNumber)) {
    throw new Error("Enter a bank name, account name, and account number together.");
  }
  if (bankTransferDetails.bankName.length > 80 ||
      bankTransferDetails.bankAccountName.length > 120 ||
      bankTransferDetails.bankAccountNumber.length > 40) {
    throw new Error("One or more bank transfer details exceed the allowed length.");
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const spreadsheet = workspaceSpreadsheet_(session.user.id);
    const settings = readWorkspace_(spreadsheet).settings;
    Object.assign(settings, bankTransferDetails);
    const settingNames = [
      "business", "owner", "email", "phone", "address",
      "bankName", "bankAccountName", "bankAccountNumber"
    ];
    writeWorkspaceSheet_(spreadsheet, "Settings", ["Setting", "Value"],
      settingNames.map(function(key) {
        return [workspaceCellValue_(key), workspaceCellValue_(settings[key])];
      }));
  } finally {
    lock.releaseLock();
  }
  return {
    ok: true,
    bankTransferDetails: hasAnyDetails ? {
      bankName: bankTransferDetails.bankName,
      accountName: bankTransferDetails.bankAccountName,
      accountNumber: bankTransferDetails.bankAccountNumber
    } : null
  };
}

function paystackApiRequest_(path, method, payload) {
  return paystackApiRequestWithSecret_(configuredPaystackSecret_(), path, method, payload);
}

function paystackApiRequestWithSecret_(secret, path, method, payload) {
  const options = {
    method: method,
    headers: { Authorization: "Bearer " + secret },
    muteHttpExceptions: true
  };
  if (payload) {
    options.contentType = "application/json";
    options.payload = JSON.stringify(payload);
  }
  const response = UrlFetchApp.fetch("https://api.paystack.co" + path, options);
  let result;
  try { result = JSON.parse(response.getContentText()); }
  catch (_) { throw new Error("Paystack returned an unreadable response."); }
  if (!result || typeof result !== "object") {
    throw new Error("Paystack returned an invalid response.");
  }
  if (response.getResponseCode() < 200 || response.getResponseCode() >= 300 || !result.status) {
    throw new Error(result.message || "Paystack could not complete the request.");
  }
  return result.data;
}

function paystackCallbackUrl_(data) {
  const origin = String(data.origin || "").trim();
  const callbackUrl = String(data.callbackUrl || "").trim();
  if (configuredOrigins_().indexOf(origin) === -1 ||
      callbackUrl.indexOf(origin + "/") !== 0 ||
      callbackUrl.length > 2000 ||
      /[?#\r\n]/.test(callbackUrl)) {
    throw new Error("The payment return URL must be a page on this approved app origin.");
  }
  return callbackUrl;
}

function paystackTransactionByReference_(reference) {
  const sheet = paystackTransactionsSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return null;
  const rows = sheet.getRange(2, 1, lastRow - 1, PAYSTACK_TRANSACTION_HEADERS.length).getValues();
  for (let i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i][0]) === reference) {
      return { sheet: sheet, row: rows[i], rowNumber: i + 2 };
    }
  }
  return null;
}

function initializePaystackPayment_(data) {
  const session = verifySession_(data);
  const plan = String(data.plan || "");
  const interval = String(data.billingInterval || "");
  const plans = configuredPlans_();
  if (!Object.prototype.hasOwnProperty.call(plans, plan) ||
      (interval !== "monthly" && interval !== "yearly")) {
    throw new Error("Choose a valid plan and billing period.");
  }
  const user = userById_(session.user.id);
  if (!user) throw new Error("Your account could not be found.");
  if (user.row[8] === "active" && portalAccessAllowed_(session.user)) {
    throw new Error("This account already has an active subscription.");
  }
  const amountKobo = interval === "yearly"
    ? plans[plan].yearlyAmountKobo
    : plans[plan].monthlyAmountKobo;
  const reference = "clasten-" + Utilities.getUuid().replace(/-/g, "");
  const transaction = paystackApiRequest_("/transaction/initialize", "post", {
    email: session.user.email,
    amount: amountKobo,
    currency: "NGN",
    reference: reference,
    callback_url: paystackCallbackUrl_(data),
    metadata: {
      accountId: session.user.id,
      plan: plan,
      billingInterval: interval
    }
  });
  if (!transaction || !transaction.authorization_url || transaction.reference !== reference) {
    throw new Error("Paystack did not return a valid checkout session.");
  }
  paystackTransactionsSheet_().appendRow([
    reference, session.user.id, plan, interval, amountKobo,
    "NGN", "initialized", new Date(), ""
  ]);
  return {
    ok: true,
    authorizationUrl: transaction.authorization_url,
    reference: reference
  };
}

function verifyPaystackPayment_(data) {
  const session = verifySession_(data);
  const reference = String(data.reference || "").trim();
  if (!/^[A-Za-z0-9_-]{10,100}$/.test(reference)) {
    throw new Error("The Paystack payment reference is invalid.");
  }
  const pending = paystackTransactionByReference_(reference);
  if (!pending || String(pending.row[1]) !== session.user.id) {
    throw new Error("This Paystack payment could not be matched to your account.");
  }
  if (String(pending.row[6]) === "paid") {
    const paidUser = userById_(session.user.id);
    if (!paidUser) throw new Error("Your account could not be found.");
    return { ok: true, user: publicUser_(paidUser.row) };
  }

  const payment = paystackApiRequest_(
    "/transaction/verify/" + encodeURIComponent(reference),
    "get",
    null
  );
  let metadata = payment && payment.metadata || {};
  if (typeof metadata === "string") {
    try { metadata = JSON.parse(metadata); }
    catch (_) { throw new Error("Paystack returned invalid payment details."); }
  }
  const user = userById_(session.user.id);
  if (!user) throw new Error("Your account could not be found.");
  if (!payment || payment.status !== "success" ||
      String(payment.reference || "") !== reference ||
      String(payment.currency || "") !== "NGN" ||
      Number(payment.amount) !== Number(pending.row[4]) ||
      String(payment.customer && payment.customer.email || "").trim().toLowerCase() !==
        String(user.row[4] || "").trim().toLowerCase() ||
      String(metadata.accountId || "") !== session.user.id ||
      String(metadata.plan || "") !== String(pending.row[2]) ||
      String(metadata.billingInterval || "") !== String(pending.row[3])) {
    throw new Error("Paystack has not confirmed a matching successful payment.");
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const latest = paystackTransactionByReference_(reference);
    if (!latest || String(latest.row[1]) !== session.user.id) {
      throw new Error("This Paystack payment could not be matched to your account.");
    }
    const latestUser = userById_(session.user.id);
    if (!latestUser) throw new Error("Your account could not be found.");
    if (String(latest.row[6]) === "paid") {
      return { ok: true, user: publicUser_(latestUser.row) };
    }
    const paidAt = new Date();
    const currentPeriodEnd = latestUser.row[14] ? new Date(latestUser.row[14]) : null;
    const trialEnd = latestUser.row[13] ? new Date(latestUser.row[13]) : null;
    let periodStart = paidAt;
    if (currentPeriodEnd && !isNaN(currentPeriodEnd.getTime()) &&
        currentPeriodEnd.getTime() > periodStart.getTime()) {
      periodStart = currentPeriodEnd;
    }
    if (trialEnd && !isNaN(trialEnd.getTime()) && trialEnd.getTime() > periodStart.getTime()) {
      periodStart = trialEnd;
    }
    const subscriptionEndsAt = addBillingPeriod_(periodStart, String(latest.row[3]));
    const amountNaira = Number(latest.row[4]) / 100;
    latestUser.sheet.getRange(latestUser.rowNumber, 9, 1, 4)
      .setValues([["active", latest.row[2], latest.row[3], amountNaira]]);
    latestUser.sheet.getRange(latestUser.rowNumber, 14).clearContent();
    latestUser.sheet.getRange(latestUser.rowNumber, 15).setValue(subscriptionEndsAt);
    latestUser.row[13] = "";
    latestUser.row[14] = subscriptionEndsAt;
    latestUser.row[8] = "active";
    latestUser.row[9] = latest.row[2];
    latestUser.row[10] = latest.row[3];
    latestUser.row[11] = amountNaira;
    latest.sheet.getRange(latest.rowNumber, 7, 1, 3)
      .setValues([["paid", latest.row[7], paidAt]]);
    return { ok: true, user: publicUser_(latestUser.row) };
  } finally {
    lock.releaseLock();
  }
}

function adminEmailConfigured_() {
  return Boolean(configuredAdminEmail_());
}

function sendEmailSafely_(recipient, subject, body, warnings, htmlBody) {
  const options = { to: recipient, subject: subject, body: body };
  if (htmlBody) options.htmlBody = htmlBody;
  if (!recipient) return;
  try {
    MailApp.sendEmail(options);
  } catch (error) {
    warnings.push("Email to " + recipient + " could not be sent: " + error.message);
  }
}

function escapeHtml_(value) {
  return String(value || "").replace(/[&<>"']/g, function(character) {
    return {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&#39;"
    }[character];
  });
}

function createUserSpreadsheet_(row) {
  const user = userById_(row[0]);
  if (!user) throw new Error("Could not find the new account in the Users sheet.");
  if (user.row[12]) {
    const existing = SpreadsheetApp.openById(String(user.row[12]));
    return { id: existing.getId(), url: existing.getUrl() };
  }

  const business = String(row[3] || row[2] || "My Properties").trim();
  const accountType = normalizeAccountType_(row[15]);
  const workbookLabel = accountType === "real_estate_agent"
    ? "Real Estate Pipeline"
    : accountType === "property_agent" ? "Agent Property Records" : "Property Records";
  const workbook = SpreadsheetApp.create("Clasten Homes - " + business + " " + workbookLabel);
  const templates = accountType === "real_estate_agent" ? {
    Listings: ["Listing", "Property type", "Address", "Price (NGN)", "Listing type", "Status", "Description", "Image URL"],
    Clients: ["Name", "Email", "Phone", "Client type", "Budget (NGN)", "Notes"],
    Leads: ["Name", "Email", "Phone", "Interest", "Status", "Source", "Notes"],
    Viewings: ["Listing", "Client", "Date", "Time", "Status", "Notes"],
    Deals: ["Listing", "Client", "Deal type", "Amount (NGN)", "Stage", "Close date", "Commission (NGN)"],
    Settings: ["Setting", "Value"]
  } : {
    Properties: ["Property name", "Address", "Units", "Occupied units", "Annual rent (NGN)", "Image URL", "Notes"],
    Tenants: ["Tenant name", "Email", "Phone", "Property", "Unit", "Lease status", "Annual rent (NGN)", "Notes"],
    Leases: ["Tenant", "Property", "Start date", "End date", "Annual rent (NGN)", "Deposit (NGN)", "Status"],
    Payments: ["Date", "Tenant", "Property", "Amount (NGN)", "Method", "Status", "Reference"],
    Maintenance: ["Request", "Property", "Priority", "Tenant", "Status", "Submitted", "Details"],
    Documents: ["Document name", "Type", "Related property / tenant", "Date", "File URL", "Notes"],
    Clients: ["Client name", "Email", "Phone", "Portfolio / Properties", "Notes"],
    Inspections: ["Property", "Inspection type", "Date", "Time", "Assigned to", "Status", "Notes"],
    Settings: ["Setting", "Value"]
  };
  if (accountType !== "property_agent") {
    delete templates.Clients;
    delete templates.Inspections;
  }
  const names = Object.keys(templates);
  const sheets = workbook.getSheets();
  sheets[0].setName(names[0]);
  names.forEach(function(name, index) {
    const sheet = index === 0 ? sheets[0] : workbook.insertSheet(name);
    sheet.appendRow(templates[name]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, templates[name].length)
      .setBackground("#10184f")
      .setFontColor("#ffffff")
      .setFontWeight("bold");
    sheet.autoResizeColumns(1, templates[name].length);
  });

  const file = DriveApp.getFileById(workbook.getId());
  file.addEditor(String(row[4]));
  user.sheet.getRange(user.rowNumber, 13).setValue(workbook.getId());
  row[12] = workbook.getId();
  return { id: workbook.getId(), url: workbook.getUrl() };
}

function notifyAccountCreation_(row) {
  const warnings = [];
  const owner = String(row[2] || "there");
  const email = String(row[4] || "");
  const accountType = normalizeAccountType_(row[15]);
  const isRealEstateAgent = accountType === "real_estate_agent";
  const workbookDescription = isRealEstateAgent
    ? "real estate pipeline workbook"
    : accountType === "property_agent" ? "property agent workbook" : "property workbook";
  const workbookTabs = isRealEstateAgent
    ? "listings, clients, leads, viewings, and deals"
    : accountType === "property_agent"
      ? "properties, tenants, leases, payments, maintenance, documents, landlord/client portfolios, and inspections"
      : "properties, tenants, leases, payments, maintenance, and documents";
  const welcomeRole = isRealEstateAgent
    ? "real estate agents"
    : accountType === "property_agent" ? "property agents" : "landlords";
  let workbookUrl = "";
  try {
    workbookUrl = createUserSpreadsheet_(row).url;
  } catch (error) {
    warnings.push("Your " + workbookDescription + " could not be created or shared: " + error.message);
  }
  const subject = "Welcome to Clasten Homes - your " + workbookDescription + " is ready";
  const sheetLinkText = workbookUrl
    ? "Open your Clasten Homes " + workbookDescription + ": " + workbookUrl
    : "Your " + workbookDescription + " is not ready yet. Please contact support.";
  const button = workbookUrl
    ? '<a href="' + escapeHtml_(workbookUrl) + '" style="display:inline-block;padding:13px 20px;border-radius:7px;background:#1748f5;color:#ffffff;text-decoration:none;font-weight:700">Open your spreadsheet</a>'
    : '<p style="color:#9b3b32">We could not prepare your spreadsheet automatically. Please contact support.</p>';
  const htmlBody =
    '<div style="margin:0;padding:32px 12px;background:#f5f7ff;font-family:Arial,sans-serif;color:#18234d">' +
      '<div style="max-width:600px;margin:0 auto;border:1px solid #e3e8f5;border-radius:12px;background:#ffffff;overflow:hidden">' +
        '<div style="padding:25px 30px;background:#10184f;color:#ffffff"><div style="font-size:12px;letter-spacing:2px;color:#9be9ff">CLASTEN HOMES</div><h1 style="margin:14px 0 0;font-size:25px">Welcome, ' + escapeHtml_(owner) + '!</h1></div>' +
        '<div style="padding:28px 30px"><p style="margin:0 0 14px;font-size:15px;line-height:1.6">Your ' + escapeHtml_(welcomeRole) + ' account is ready. We created a private ' + escapeHtml_(workbookDescription) + ' for <strong>' + escapeHtml_(row[3] || "your portfolio") + '</strong>.</p>' +
        '<div style="margin:22px 0;text-align:center">' + button + '</div>' +
        '<p style="font-size:13px;line-height:1.6;color:#64708f">Your workbook includes tabs for ' + escapeHtml_(workbookTabs) + '. It has been shared with this email address.</p>' +
        '<p style="font-size:12px;line-height:1.6;color:#7a847f">Keep this email for a quick link to your workbook. You can start by adding your first ' + (isRealEstateAgent ? "listing" : "property") + '.</p>' +
        '<hr style="border:0;border-top:1px solid #e3e8f5;margin:24px 0"><p style="font-size:11px;color:#707b98">Clasten Homes · Workspace for ' + escapeHtml_(welcomeRole) + '</p></div>' +
      '</div></div>';
  sendEmailSafely_(
    email,
    subject,
    "Hello " + owner + ",\n\nYour Clasten Homes account has been created.\n\n" + sheetLinkText +
      "\n\nYour workbook includes tabs for " + workbookTabs + ".\n\nClasten Homes",
    warnings,
    htmlBody
  );
  if (adminEmailConfigured_()) {
    sendEmailSafely_(
      configuredAdminEmail_(),
      "New Clasten Homes account",
      "A new Clasten Homes account was created.\n\nName: " + owner +
        "\nBusiness: " + String(row[3] || "") + "\nEmail: " + email,
      warnings
    );
  } else {
    warnings.push("Admin email is not configured in Code.gs.");
  }
  return warnings.join(" ");
}

function saveInquiry_(data) {
  if (data.website) return { ok: true };
  const type = String(data.type || "");
  const name = String(data.name || "").trim();
  const email = String(data.email || "").trim().toLowerCase();
  const business = String(data.business || "").trim();
  const message = String(data.message || "").trim();
  if ((type !== "contact" && type !== "demo") || !name || name.length > 120 ||
      !isValidEmail_(email) || !message || message.length > 5000 || business.length > 160) {
    throw new Error("Provide a valid inquiry type, name, email, and message.");
  }
  const sheetName = type === "demo" ? "Demo Requests" : "Contact Messages";
  const sheet = sheetWithHeaders_(sheetName, [
    "Submitted at", "Name", "Email", "Business", "Message"
  ]);
  sheet.appendRow([new Date(), name, email, business, message]);
  const warnings = [];
  const subject = type === "demo" ? "New Clasten Homes demo request" : "New Clasten Homes contact message";
  const adminBody = "Type: " + type + "\nName: " + name + "\nEmail: " + email +
    "\nBusiness: " + business + "\n\n" + message;
  if (adminEmailConfigured_()) {
    sendEmailSafely_(configuredAdminEmail_(), subject, adminBody, warnings);
  } else {
    warnings.push("Admin email is not configured in Code.gs.");
  }
  sendEmailSafely_(
    email,
    type === "demo" ? "We received your Clasten Homes demo request" : "We received your Clasten Homes message",
    "Hello " + name + ",\n\nWe received your " +
      (type === "demo" ? "demo request" : "message") +
      " and will follow up with you.\n\nClasten Homes",
    warnings
  );
  return { ok: true, notificationWarning: warnings.join(" ") };
}

function isValidEmail_(email) {
  return String(email || "").length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ""));
}

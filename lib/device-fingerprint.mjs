/**
 * Device fingerprint & provenance (v3.11.0).
 *
 * Before this, an AVD pass and a physical-phone pass were indistinguishable
 * in the verification matrix, and receipts recorded only a serial inside a
 * message string. The fingerprint is structured, serial-free (the serial
 * stays in the receipt's existing device_serial field; the fingerprint hash
 * covers model/SDK/ABI/page-size/WebView/class only), and classification
 * uses two independent signals: emulator properties and serial shape.
 * Empty/unreadable properties classify as "unknown" — never guessed
 * physical, because BOOT+PERF physical provenance gates playable_ok.
 */
import crypto from "node:crypto";

export const DEVICE_CLASSES = ["physical", "avd", "headless", "unknown"];

/** Parse `adb shell getprop` dump format: [key]: [value] per line. */
export function parseGetprop(text) {
  const props = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const m = line.match(/^\[([^\]]+)\]:\s*\[(.*)\]\s*$/);
    if (m) props[m[1]] = m[2];
  }
  return props;
}

const EMULATOR_HARDWARE = new Set(["ranchu", "goldfish", "vbox86", "ttVM_x86", "nox", "cuttlefish"]);

export function classifyDevice({ props = {}, serial = null, lane = null } = {}) {
  const signals = [];
  if (props["ro.kernel.qemu"] === "1") signals.push("ro.kernel.qemu=1");
  if (EMULATOR_HARDWARE.has(props["ro.hardware"] || "")) signals.push(`ro.hardware=${props["ro.hardware"]}`);
  if (/sdk_gphone|emulator|generic.*x86/i.test(props["ro.product.model"] || "")) {
    signals.push(`ro.product.model=${props["ro.product.model"]}`);
  }
  if (serial && /^emulator-\d+$/.test(String(serial))) signals.push(`serial=${serial}`);
  if (signals.length > 0) return { device_class: "avd", emulator_signals: signals };
  const hasIdentity = Boolean(props["ro.product.model"] && props["ro.build.version.sdk"]);
  if (hasIdentity && lane !== "avd") return { device_class: "physical", emulator_signals: signals };
  if (lane === "avd") return { device_class: "avd", emulator_signals: [...signals, "lane=avd"] };
  return { device_class: "unknown", emulator_signals: signals };
}

export function buildFingerprint({ props = {}, serial = null, lane = null, pageSize = null, webviewVersion = null } = {}) {
  const { device_class, emulator_signals } = classifyDevice({ props, serial, lane });
  const fp = {
    device_class,
    model: props["ro.product.model"] || null,
    sdk: props["ro.build.version.sdk"] ? Number(props["ro.build.version.sdk"]) || null : null,
    abi: props["ro.product.cpu.abi"] || null,
    page_size: pageSize ? Number(pageSize) || null : null,
    webview_version: webviewVersion || null,
    emulator_signals,
  };
  fp.fingerprint_sha256 = crypto
    .createHash("sha256")
    .update(JSON.stringify([fp.device_class, fp.model, fp.sdk, fp.abi, fp.page_size, fp.webview_version]))
    .digest("hex");
  return fp;
}

/**
 * Collect a fingerprint over adb. `execAdb(argsArray)` must return stdout
 * as a string and may throw; every probe is best-effort and an unreadable
 * device yields device_class "unknown", not an invented physical phone.
 */
export function collectDeviceFingerprint(execAdb, { serial = null, lane = null, pageSize = null } = {}) {
  let props = {};
  try {
    props = parseGetprop(execAdb(["shell", "getprop"]));
  } catch {}
  let webviewVersion = null;
  for (const pkg of ["com.google.android.webview", "com.android.chrome"]) {
    try {
      const out = execAdb(["shell", "dumpsys", "package", pkg]);
      const m = String(out).match(/versionName=([^\s]+)/);
      if (m) {
        webviewVersion = `${pkg}@${m[1]}`;
        break;
      }
    } catch {}
  }
  return buildFingerprint({ props, serial, lane, pageSize, webviewVersion });
}

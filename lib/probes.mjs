/**
 * portify source probes — facade.
 *
 * Implementation split by format family under lib/probes/ in v3.11.1
 * Phase C (walk / engine-archives / console-formats / ps-pkg /
 * commercial-magic / console-image / scan). This file re-exports the exact public surface
 * the monolith had, so existing importers do not change. New probes go in
 * the family module, not here; export them here only if they are public.
 */
export { walkFiles } from "./probes/walk.mjs";
export { inspectPckHeader, inspectGameMakerArchive, estimateSourceFootprint } from "./probes/engine-archives.mjs";
export {
  detectIsoSectorGeometry, detectDolRel, detectRpxRpl, detectNsoNroNsp,
  detectCia3dsNds, detectXbe, detectXex, detectEbootSelf, detectVpk,
  detectIpaMachO, detectApkArm32Only,
} from "./probes/console-formats.mjs";
export { detectPsPkg, isPsLicenseName, peekZipEntryHead } from "./probes/ps-pkg.mjs";
export { detectCommercialBinaryMagic } from "./probes/commercial-magic.mjs";
export { probeConsoleImage } from "./probes/console-image.mjs";
export { scanSourceGameDir } from "./probes/scan.mjs";

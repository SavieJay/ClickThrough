import { strToU8, zipSync } from 'fflate';
import type { LmsFormat } from '@clickthrough/shared';
import { lmsRuntime, type LmsRuntimeConfig } from './runtime';

/**
 * Build an LMS package that embeds the published player and reports to the LMS through a
 * small bridge script. The video itself is streamed from ClickThrough, so packages stay tiny
 * and pick up edits after republishing.
 */
export interface LmsPackageInput {
  format: LmsFormat;
  publicId: string;
  title: string;
  description: string | null;
  webOrigin: string;
  completion: 'watched' | 'passed';
  /** 0–100; only used when completion is 'passed'. */
  masteryScore: number | null;
}

export const RUNTIME_FILE = 'clickthrough-lms.js';

const xml = (s: string) =>
  s.replace(
    /[<>&"']/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!,
  );

export function activityIri(webOrigin: string, publicId: string) {
  return `${webOrigin}/v/${publicId}`;
}

function mastery(input: LmsPackageInput) {
  return input.completion === 'passed' ? input.masteryScore : null;
}

export function runtimeScript(cfg: LmsRuntimeConfig) {
  return `/* ClickThrough LMS bridge (${cfg.format}). Generated file. */\n(${lmsRuntime.toString()})(window, ${JSON.stringify(cfg)});\n`;
}

export function launchPage(input: LmsPackageInput) {
  const src = `${input.webOrigin}/embed/${encodeURIComponent(input.publicId)}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${xml(input.title)}</title>
<style>html,body{margin:0;height:100%;background:#000}iframe{display:block;border:0;width:100%;height:100%}</style>
</head>
<body>
<iframe id="ct-player" src="${xml(src)}" title="${xml(input.title)}" allow="autoplay; fullscreen; picture-in-picture; clipboard-write" allowfullscreen></iframe>
<script src="${RUNTIME_FILE}"></script>
</body>
</html>
`;
}

function scorm12Manifest(i: LmsPackageInput) {
  const m = mastery(i);
  return `<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="clickthrough-${xml(i.publicId)}" version="1.0"
  xmlns="http://www.imsproject.org/xsd/imscp_rootv1p1p2"
  xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_rootv1p2"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="http://www.imsproject.org/xsd/imscp_rootv1p1p2 imscp_rootv1p1p2.xsd http://www.imsglobal.org/xsd/imsmd_rootv1p2p1 imsmd_rootv1p2p1.xsd http://www.adlnet.org/xsd/adlcp_rootv1p2 adlcp_rootv1p2.xsd">
  <metadata>
    <schema>ADL SCORM</schema>
    <schemaversion>1.2</schemaversion>
  </metadata>
  <organizations default="org-1">
    <organization identifier="org-1">
      <title>${xml(i.title)}</title>
      <item identifier="item-1" identifierref="res-1" isvisible="true">
        <title>${xml(i.title)}</title>${m === null ? '' : `\n        <adlcp:masteryscore>${m}</adlcp:masteryscore>`}
      </item>
    </organization>
  </organizations>
  <resources>
    <resource identifier="res-1" type="webcontent" adlcp:scormtype="sco" href="index.html">
      <file href="index.html"/>
      <file href="${RUNTIME_FILE}"/>
    </resource>
  </resources>
</manifest>
`;
}

function scorm2004Manifest(i: LmsPackageInput) {
  const m = mastery(i);
  const seq =
    m === null
      ? ''
      : `
        <imsss:sequencing>
          <imsss:objectives>
            <imsss:primaryObjective objectiveID="primary" satisfiedByMeasure="true">
              <imsss:minNormalizedMeasure>${m / 100}</imsss:minNormalizedMeasure>
            </imsss:primaryObjective>
          </imsss:objectives>
        </imsss:sequencing>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="clickthrough-${xml(i.publicId)}" version="1"
  xmlns="http://www.imsglobal.org/xsd/imscp_v1p1"
  xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_v1p3"
  xmlns:adlseq="http://www.adlnet.org/xsd/adlseq_v1p3"
  xmlns:adlnav="http://www.adlnet.org/xsd/adlnav_v1p3"
  xmlns:imsss="http://www.imsglobal.org/xsd/imsss"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
  xsi:schemaLocation="http://www.imsglobal.org/xsd/imscp_v1p1 imscp_v1p1.xsd http://www.adlnet.org/xsd/adlcp_v1p3 adlcp_v1p3.xsd http://www.adlnet.org/xsd/adlseq_v1p3 adlseq_v1p3.xsd http://www.adlnet.org/xsd/adlnav_v1p3 adlnav_v1p3.xsd http://www.imsglobal.org/xsd/imsss imsss_v1p0.xsd">
  <metadata>
    <schema>ADL SCORM</schema>
    <schemaversion>2004 4th Edition</schemaversion>
  </metadata>
  <organizations default="org-1">
    <organization identifier="org-1">
      <title>${xml(i.title)}</title>
      <item identifier="item-1" identifierref="res-1">
        <title>${xml(i.title)}</title>${seq}
      </item>
    </organization>
  </organizations>
  <resources>
    <resource identifier="res-1" type="webcontent" adlcp:scormType="sco" href="index.html">
      <file href="index.html"/>
      <file href="${RUNTIME_FILE}"/>
    </resource>
  </resources>
</manifest>
`;
}

function tincanXml(i: LmsPackageInput) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<tincan xmlns="http://projecttincan.com/tincan.xsd">
  <activities>
    <activity id="${xml(activityIri(i.webOrigin, i.publicId))}" type="http://adlnet.gov/expapi/activities/course">
      <name>${xml(i.title)}</name>
      <description lang="en-US">${xml(i.description ?? i.title)}</description>
      <launch lang="en-US">index.html</launch>
    </activity>
  </activities>
</tincan>
`;
}

function cmi5Xml(i: LmsPackageInput) {
  const m = mastery(i);
  const iri = activityIri(i.webOrigin, i.publicId);
  const moveOn = m === null ? 'Completed' : 'CompletedAndPassed';
  const desc = xml(i.description ?? i.title);
  return `<?xml version="1.0" encoding="UTF-8"?>
<courseStructure xmlns="https://w3id.org/xapi/profiles/cmi5/v1/CourseStructure.xsd">
  <course id="${xml(iri)}/course">
    <title><langstring lang="en-US">${xml(i.title)}</langstring></title>
    <description><langstring lang="en-US">${desc}</langstring></description>
  </course>
  <au id="${xml(iri)}" moveOn="${moveOn}"${m === null ? '' : ` masteryScore="${m / 100}"`} launchMethod="AnyWindow">
    <title><langstring lang="en-US">${xml(i.title)}</langstring></title>
    <description><langstring lang="en-US">${desc}</langstring></description>
    <url>index.html</url>
  </au>
</courseStructure>
`;
}

const MANIFESTS: Record<LmsFormat, [string, (i: LmsPackageInput) => string]> = {
  scorm12: ['imsmanifest.xml', scorm12Manifest],
  scorm2004: ['imsmanifest.xml', scorm2004Manifest],
  xapi: ['tincan.xml', tincanXml],
  cmi5: ['cmi5.xml', cmi5Xml],
};

/** File name → contents, before zipping (exposed for validation tests). */
export function lmsPackageFiles(input: LmsPackageInput): Record<string, string> {
  const [manifestName, manifest] = MANIFESTS[input.format];
  return {
    [manifestName]: manifest(input),
    'index.html': launchPage(input),
    [RUNTIME_FILE]: runtimeScript({
      format: input.format,
      playerOrigin: new URL(input.webOrigin).origin,
      activityId: activityIri(input.webOrigin, input.publicId),
      title: input.title,
      completion: input.completion,
      masteryScore: mastery(input),
    }),
  };
}

export function buildLmsPackage(input: LmsPackageInput): Uint8Array {
  const files = lmsPackageFiles(input);
  // Fixed mtime keeps packages byte-identical for the same input.
  const mtime = new Date('2026-01-01T00:00:00Z');
  return zipSync(
    Object.fromEntries(Object.entries(files).map(([k, v]) => [k, [strToU8(v), { mtime }]])),
    { level: 9 },
  );
}

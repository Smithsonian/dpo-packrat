import * as DBAPI from '../db';
import * as COMMON from '@dpo-packrat/common';

// A published value is any state other than Not Published (Public / Public Unlisted / Internal).
// Only these carry a live EDAN presence and can be drafted or unpublished.
export function isPublishedState(s: COMMON.ePublishedState): boolean {
    return s === COMMON.ePublishedState.ePublished ||
        s === COMMON.ePublishedState.eAPIOnly ||
        s === COMMON.ePublishedState.eInternal;
}

// Read after.eState from a publish/unpublish audit payload (shape emitted by publish.ts /
// RetireExecutorDeps.ts / the bulk publish tools: { before, after: { eState, eStateName } }). Parsed
// defensively — an unreadable or unknown payload yields null so the caller drops to the legacy
// version-chain read.
export function parsePublishedStateFromAudit(data: string | null): COMMON.ePublishedState | null {
    if (!data)
        return null;
    try {
        const parsed = JSON.parse(data);
        const eState: unknown = parsed?.after?.eState;
        if (typeof eState !== 'number' || COMMON.ePublishedState[eState] === undefined)
            return null;
        return eState as COMMON.ePublishedState;
    } catch {
        return null;
    }
}

// Minimal SystemObjectVersion projection the derivation needs: identity (for chain ordering),
// published state, and creation time (for draft-drift detection).
export type PublishedStateVersion = {
    idSystemObjectVersion: number;
    published: COMMON.ePublishedState;
    dateCreated: Date;
};

// Pure derivation of an object's CURRENT published state + draft flag from the latest publish/unpublish
// audit event (its parsed after.eState `eventState` and timestamp `eventWhen`), the latest content
// version, and the full version chain. No DB access, so the whole publish-state matrix is unit-testable.
export function derivePublishedState(eventState: COMMON.ePublishedState | null, eventWhen: Date | null,
    latest: PublishedStateVersion | null, allVersions: PublishedStateVersion[],
    lastConfigChangeWhen: Date | null = null): { publishedEnum: COMMON.ePublishedState; isDraft: boolean } {
    // Audit-derived path: the event is the authoritative current state.
    if (eventState !== null && eventWhen !== null) {
        // Draft = currently published AND something publish-affecting has drifted since that publish.
        // Two drift sources: (a) content — publishing mutates a version in place without bumping
        // DateCreated, so a later edit rolls a newer SOV; (b) configuration that rolls no new SOV but
        // still requires a republish (e.g. a license reassignment), detected via its audit timestamp.
        const contentDrift: boolean = latest !== null && latest.dateCreated.getTime() > eventWhen.getTime();
        const configDrift: boolean = lastConfigChangeWhen !== null && lastConfigChangeWhen.getTime() > eventWhen.getTime();
        const isDraft: boolean = isPublishedState(eventState) && (contentDrift || configDrift);
        return { publishedEnum: eventState, isDraft };
    }

    // Legacy fallback (no usable audit event): compute from the version chain. Current state is the
    // latest version's state; draft = latest version newer than the last published version and itself
    // not published. No regression for un-audited objects; reconciled by the EDAN sync work.
    const publishedEnum: COMMON.ePublishedState = latest ? latest.published : COMMON.ePublishedState.eNotPublished;
    let isDraft: boolean = false;
    if (allVersions.length > 0) {
        const sorted = [...allVersions].sort((a, b) => b.idSystemObjectVersion - a.idSystemObjectVersion);
        const latestV = sorted[0];
        const lastPublished = sorted.find(v => isPublishedState(v.published)) ?? null;
        if (lastPublished)
            isDraft = latestV.idSystemObjectVersion > lastPublished.idSystemObjectVersion
                && !isPublishedState(latestV.published);
    }
    return { publishedEnum, isDraft };
}

/** Most recent version carrying a published state, or null when none was ever published. */
export function lastPublishedVersion(versions: PublishedStateVersion[]): PublishedStateVersion | null {
    return [...versions]
        .sort((a, b) => b.idSystemObjectVersion - a.idSystemObjectVersion)
        .find(v => isPublishedState(v.published)) ?? null;
}

export type PublishedStateResolution = {
    publishedEnum: COMMON.ePublishedState;
    isDraft: boolean;
    /** When the current published state took effect: the publication audit event's date, or (legacy)
     *  the creation date of the last published version. Null when unknown or never published. */
    publishedWhen: Date | null;
    latest: PublishedStateVersion | null;
    /** Full version chain; populated only on the legacy (no audit event) path. */
    allVersions: PublishedStateVersion[];
    /** True when derived from a publish/unpublish audit event rather than the legacy version chain. */
    fromAudit: boolean;
};

function toVersion(v: DBAPI.SystemObjectVersion): PublishedStateVersion {
    return { idSystemObjectVersion: v.idSystemObjectVersion, published: v.publishedStateEnum(), dateCreated: v.DateCreated };
}

/**
 * Display rule for an object's current publication state. Derived from the authoritative publish/unpublish
 * audit trail rather than SystemObjectVersion.PublishedState: the version field is reset to eNotPublished
 * on every content edit, so reading the latest version mislabels a still-live scene as Not Published. The
 * audit events are unambiguous, timestamped, and PROTECT-tier (never pruned). Any path that writes
 * PublishedState for a publish/unpublish MUST emit eActionPublish / eActionUnpublish, or this breaks.
 * Objects with no usable audit event fall back to the version chain.
 */
export async function resolvePublishedState(idSystemObject: number): Promise<PublishedStateResolution> {
    const publicationEvent: DBAPI.Audit | null = await DBAPI.Audit.fetchLatestPublicationEvent(idSystemObject);
    const eventState: COMMON.ePublishedState | null = publicationEvent ? parsePublishedStateFromAudit(publicationEvent.Data) : null;
    const fromAudit: boolean = eventState !== null && publicationEvent !== null;

    const latestSOV: DBAPI.SystemObjectVersion | null = await DBAPI.SystemObjectVersion.fetchLatestFromSystemObject(idSystemObject);
    const latest: PublishedStateVersion | null = latestSOV ? toVersion(latestSOV) : null;

    // Only the legacy fallback consults the full version chain.
    let allVersions: PublishedStateVersion[] = [];
    if (!fromAudit) {
        const versions: DBAPI.SystemObjectVersion[] | null = await DBAPI.SystemObjectVersion.fetchFromSystemObject(idSystemObject);
        allVersions = (versions ?? []).map(toVersion);
    }

    // A license reassignment rolls no new content version but still requires a republish, so treat a
    // license change made after the last publication as draft drift. Only consulted on the audit path.
    let lastConfigChangeWhen: Date | null = null;
    if (fromAudit) {
        const licenseEvent: DBAPI.Audit | null = await DBAPI.Audit.fetchLatestEventOfTypes(idSystemObject,
            [DBAPI.eAuditType.eActionAssignLicense, DBAPI.eAuditType.eActionClearLicense, DBAPI.eAuditType.eActionLicenseUpdate]);
        lastConfigChangeWhen = licenseEvent ? licenseEvent.AuditDate : null;
    }

    const eventWhen: Date | null = (fromAudit && publicationEvent) ? publicationEvent.AuditDate : null;
    const { publishedEnum, isDraft } = derivePublishedState(eventState, eventWhen, latest, allVersions, lastConfigChangeWhen);

    let publishedWhen: Date | null = null;
    if (fromAudit)
        publishedWhen = isPublishedState(publishedEnum) ? eventWhen : null;
    else if (isPublishedState(publishedEnum) || isDraft)
        publishedWhen = lastPublishedVersion(allVersions)?.dateCreated ?? null;

    return { publishedEnum, isDraft, publishedWhen, latest, allVersions, fromAudit };
}

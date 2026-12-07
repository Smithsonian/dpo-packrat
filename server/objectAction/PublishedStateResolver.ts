import * as DBAPI from '../db';
import * as COMMON from '@dpo-packrat/common';
import { lastPublishedVersion, parsePublishedStateFromAudit, PublishedStateVersion } from '../utils/publishedState';

/**
 * Pure decision of the publication state an object action (retire) should assume is live in EDAN.
 *
 * SystemObjectVersion.PublishedState is reset to eNotPublished whenever a new version is rolled
 * (asset update, download generation, custom download ingest), while the scene stays live in EDAN.
 * The latest version's flag therefore cannot be used to decide whether an unpublish is needed.
 *
 *   1. The newest publish/unpublish audit event is authoritative when present (`eventState`).
 *   2. Otherwise (objects published before publication events were audited), fall back to the most
 *      recent version that carries a published state. This errs toward "published": a redundant
 *      unpublish is harmless, whereas a missed one leaves a retired object live in EDAN.
 */
export function effectivePublishedState(eventState: COMMON.ePublishedState | null, versions: PublishedStateVersion[]): COMMON.ePublishedState {
    if (eventState !== null)
        return eventState;

    return lastPublishedVersion(versions)?.published ?? COMMON.ePublishedState.eNotPublished;
}

/** Publication state an object action should assume is live in EDAN for the given SystemObject. */
export async function resolveEffectivePublishedState(idSystemObject: number): Promise<COMMON.ePublishedState> {
    const publicationEvent: DBAPI.Audit | null = await DBAPI.Audit.fetchLatestPublicationEvent(idSystemObject);
    const eventState: COMMON.ePublishedState | null = publicationEvent ? parsePublishedStateFromAudit(publicationEvent.Data) : null;
    if (eventState !== null)
        return eventState;

    const SOVs: DBAPI.SystemObjectVersion[] | null = await DBAPI.SystemObjectVersion.fetchFromSystemObject(idSystemObject);
    const versions: PublishedStateVersion[] = (SOVs ?? []).map(v => ({
        idSystemObjectVersion: v.idSystemObjectVersion, published: v.publishedStateEnum(), dateCreated: v.DateCreated }));
    return effectivePublishedState(null, versions);
}

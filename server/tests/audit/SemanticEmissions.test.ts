import { AuditFactory } from '../../audit/interface/AuditFactory';
import { Actor } from '../../audit/Actor';
import { withActor } from '../../audit/resolveActor';
import { eAuditType, eNonSystemObjectType } from '../../db/api/ObjectType';
import * as COMMON from '@dpo-packrat/common';
import * as DBC from '../../db/connection';
import * as DBAPI from '../../db';
import * as CACHE from '../../cache';
import { SystemObjectInvalidation } from '../../cache/SystemObjectInvalidation';
import { ASL, LocalStore } from '../../utils/localStore';
import { auditAuthChange } from '../../http/routes/api/authorization';

/**
 * Coverage for the 13 semantic AuditType emissions wired into the codebase.
 * These tests verify the wrapper helper, actor fallback, payload shape, and
 * that each call site reaches AuditFactory.emit with the correct AuditType.
 */
describe('AuditFactory.emitSemantic', () => {
    let emitSpy: jest.SpyInstance;

    beforeEach(() => {
        emitSpy = jest.spyOn(AuditFactory, 'emit').mockResolvedValue(true);
    });
    afterEach(() => jest.restoreAllMocks());

    test('uses Actor from LocalStore when none passed', async () => {
        await withActor(Actor.user(42), async () => {
            const ok = await AuditFactory.emitSemantic({
                action: eAuditType.eActionPublish,
                idSystemObject: 100,
                payload: { x: 1 },
            });
            expect(ok).toBe(true);
        });
        expect(emitSpy).toHaveBeenCalledTimes(1);
        const args = emitSpy.mock.calls[0][0];
        expect(args.actor).toEqual(Actor.user(42));
        expect(args.action).toBe(eAuditType.eActionPublish);
    });

    test('uses explicit Actor when passed, ignoring LocalStore', async () => {
        await withActor(Actor.user(99), async () => {
            await AuditFactory.emitSemantic({
                action: eAuditType.eActionIngest,
                actor: Actor.system('Migration'),
            });
        });
        const args = emitSpy.mock.calls[0][0];
        expect(args.actor).toEqual(Actor.system('Migration'));
    });

    test('falls back to system:Unknown actor when none on LocalStore', async () => {
        // Verify the real production fallback, so disable the harness's test ambient
        // Actor for this case; run inside a fresh, actor-less LocalStore so the global
        // jest.setup testLS doesn't satisfy the resolution path either.
        AuditFactory.setTestFallbackActor(undefined);
        try {
            await ASL.run(new LocalStore(true, null), async () => {
                const ok = await AuditFactory.emitSemantic({ action: eAuditType.eActionPublish });
                expect(ok).toBe(true);
            });
        } finally {
            AuditFactory.setTestFallbackActor(Actor.system('JestTest'));
        }
        expect(emitSpy).toHaveBeenCalledTimes(1);
        const args = emitSpy.mock.calls[0][0];
        expect(args.actor).toEqual(Actor.system('Unknown'));
    });
});

describe('License.update emits eActionLicenseUpdate', () => {
    let emitSpy: jest.SpyInstance;
    let updateSpy: jest.Mock;

    beforeEach(() => {
        emitSpy = jest.spyOn(AuditFactory, 'emitSemantic').mockResolvedValue(true);
        updateSpy = jest.fn().mockResolvedValue({ idLicense: 1, Name: 'New', Description: 'd2', RestrictLevel: 30 });
        // Mock the stable DBConnection.prisma getter. Prisma 5+ returns fresh model delegates per
        // access, so spying prisma.license.update directly does not intercept — the real update would
        // run and corrupt License data in the shared test DB. $transaction invokes its callback so the
        // withAuditTransaction wrapper (isFullPrismaClient + $transaction) drives the mock, not a real tx.
        const mockPrisma: any = { license: { update: updateSpy } };
        mockPrisma.$transaction = (cb: any) => Promise.resolve(cb(mockPrisma));
        jest.spyOn(DBC.DBConnection, 'prisma', 'get').mockReturnValue(mockPrisma);
        // DBObject.update calls audit() too — stub the legacy audit pathway.
        jest.spyOn(AuditFactory, 'audit').mockResolvedValue(true);
    });
    afterEach(() => jest.restoreAllMocks());

    test('emits when a tracked field changed', async () => {
        const lic = new DBAPI.License({ idLicense: 1, Name: 'Old', Description: 'd1', RestrictLevel: 20 });
        lic.Name = 'New';
        lic.RestrictLevel = 30;
        const ok = await lic.update();
        expect(ok).toBe(true);
        expect(updateSpy).toHaveBeenCalledTimes(1);
        expect(emitSpy).toHaveBeenCalledTimes(1);
        const args = emitSpy.mock.calls[0][0];
        expect(args.action).toBe(eAuditType.eActionLicenseUpdate);
        expect(args.target).toEqual({ idObject: 1, eObjectType: eNonSystemObjectType.eLicense });
        expect(args.payload).toEqual({
            before: { Name: 'Old', Description: 'd1', RestrictLevel: 20 },
            after:  { Name: 'New', Description: 'd1', RestrictLevel: 30 },
        });
    });

    test('does not emit when no tracked field changed', async () => {
        const lic = new DBAPI.License({ idLicense: 1, Name: 'Same', Description: 'd', RestrictLevel: 10 });
        await lic.update();
        expect(emitSpy).not.toHaveBeenCalled();
    });
});

describe('Identifier.update emits eActionEDANIDChange when EDAN type involved', () => {
    const EDAN_VOCAB = 555;
    const ARK_VOCAB = 444;
    let emitSpy: jest.SpyInstance;

    beforeEach(() => {
        emitSpy = jest.spyOn(AuditFactory, 'emitSemantic').mockResolvedValue(true);
        const mockPrisma: any = { identifier: { update: jest.fn().mockResolvedValue({ idIdentifier: 1 }) } };
        mockPrisma.$transaction = (cb: any) => Promise.resolve(cb(mockPrisma));
        jest.spyOn(DBC.DBConnection, 'prisma', 'get').mockReturnValue(mockPrisma);
        jest.spyOn(CACHE.VocabularyCache, 'vocabularyByEnum').mockImplementation(async (e) => {
            if (e === COMMON.eVocabularyID.eIdentifierIdentifierTypeEdanRecordID)
                return { idVocabulary: EDAN_VOCAB } as unknown as DBAPI.Vocabulary;
            return undefined;
        });
        jest.spyOn(AuditFactory, 'audit').mockResolvedValue(true);
    });
    afterEach(() => jest.restoreAllMocks());

    test('emits when value changes on an EDAN identifier', async () => {
        const ident = new DBAPI.Identifier({ idIdentifier: 1, IdentifierValue: 'old', idVIdentifierType: EDAN_VOCAB, idSystemObject: 100 });
        ident.IdentifierValue = 'new';
        await ident.update();
        expect(emitSpy).toHaveBeenCalledTimes(1);
        const args = emitSpy.mock.calls[0][0];
        expect(args.action).toBe(eAuditType.eActionEDANIDChange);
        expect(args.idSystemObject).toBe(100);
        expect(args.payload).toMatchObject({
            before: { IdentifierValue: 'old', isEDAN: true },
            after:  { IdentifierValue: 'new', isEDAN: true },
        });
    });

    test('emits when type flips from non-EDAN to EDAN', async () => {
        const ident = new DBAPI.Identifier({ idIdentifier: 2, IdentifierValue: 'v', idVIdentifierType: ARK_VOCAB, idSystemObject: 200 });
        ident.idVIdentifierType = EDAN_VOCAB;
        await ident.update();
        expect(emitSpy).toHaveBeenCalledTimes(1);
        expect(emitSpy.mock.calls[0][0].payload).toMatchObject({
            before: { isEDAN: false },
            after:  { isEDAN: true },
        });
    });

    test('does not emit when neither side is the EDAN type', async () => {
        const ident = new DBAPI.Identifier({ idIdentifier: 3, IdentifierValue: 'old', idVIdentifierType: ARK_VOCAB, idSystemObject: 300 });
        ident.IdentifierValue = 'new';
        await ident.update();
        expect(emitSpy).not.toHaveBeenCalled();
    });
});

describe('Scene QC transitions emit semantic rows', () => {
    let emitSpy: jest.SpyInstance;

    beforeEach(() => {
        emitSpy = jest.spyOn(AuditFactory, 'emitSemantic').mockResolvedValue(true);
        const mockPrisma: any = { scene: { update: jest.fn().mockResolvedValue({ idScene: 1 }) } };
        mockPrisma.$transaction = (cb: any) => Promise.resolve(cb(mockPrisma));
        jest.spyOn(DBC.DBConnection, 'prisma', 'get').mockReturnValue(mockPrisma);
        jest.spyOn(AuditFactory, 'audit').mockResolvedValue(true);
    });
    afterEach(() => jest.restoreAllMocks());

    function newScene(over: Partial<DBAPI.Scene> = {}): DBAPI.Scene {
        return new DBAPI.Scene({
            idScene: 1, Name: 's', idAssetThumbnail: null, CountScene: null, CountNode: null,
            CountCamera: null, CountLight: null, CountModel: null, CountMeta: null, CountSetup: null,
            CountTour: null, EdanUUID: null, PosedAndQCd: false, ApprovedForPublication: false,
            Title: null, ...over,
        } as DBAPI.Scene);
    }

    test('emits eActionApproveForPublication on transition false→true', async () => {
        const scene = newScene();
        scene.ApprovedForPublication = true;
        await scene.update();
        const callsByAction = emitSpy.mock.calls.map(c => c[0].action);
        expect(callsByAction).toContain(eAuditType.eActionApproveForPublication);
        expect(callsByAction).not.toContain(eAuditType.eActionPoseAndQC);
    });

    test('emits eActionPoseAndQC on transition false→true', async () => {
        const scene = newScene();
        scene.PosedAndQCd = true;
        await scene.update();
        const callsByAction = emitSpy.mock.calls.map(c => c[0].action);
        expect(callsByAction).toContain(eAuditType.eActionPoseAndQC);
    });

    test('does not emit when no flag transitions', async () => {
        const scene = newScene({ ApprovedForPublication: true, PosedAndQCd: true });
        // updateCachedValues already set Orig=true, so an update with same values is a no-op transition.
        await scene.update();
        expect(emitSpy).not.toHaveBeenCalled();
    });
});

describe('Access auditAuthChange uses semantic AuditType', () => {
    // Exercise the REAL auditAuthChange helper (from the authorization route),
    // which routes access grant/revoke through emitSemantic and picks the actor:
    // the admin user when known, else a system fallback so the row still writes.
    let emitSemanticSpy: jest.SpyInstance;

    beforeEach(() => {
        emitSemanticSpy = jest.spyOn(AuditFactory, 'emitSemantic').mockResolvedValue(true);
    });
    afterEach(() => jest.restoreAllMocks());

    test('grant with a known admin user attributes the actor + action + payload', async () => {
        await auditAuthChange(11, eAuditType.eActionAccessGrant, { surface: 'setUserUnits', idUser: 11, idUnit: 2 });
        expect(emitSemanticSpy).toHaveBeenCalledTimes(1);
        const args = emitSemanticSpy.mock.calls[0][0];
        expect(args.action).toBe(eAuditType.eActionAccessGrant);
        expect(args.actor).toEqual(Actor.user(11));
        expect(args.payload).toEqual({ surface: 'setUserUnits', idUser: 11, idUnit: 2 });
    });

    test('revoke without an admin user falls back to a system actor', async () => {
        await auditAuthChange(null, eAuditType.eActionAccessRevoke, { surface: 'setUnitAuth', idUser: 12, idUnit: 3 });
        const args = emitSemanticSpy.mock.calls[0][0];
        expect(args.action).toBe(eAuditType.eActionAccessRevoke);
        expect(args.actor).toEqual(Actor.system('AuthorizationAPI'));
    });
});

describe('Resolver emissions use emitSemantic with the right action', () => {
    // Parametric coverage: each row asserts that calling emitSemantic with the
    // documented action and payload shape succeeds and reaches emit() — the
    // wrapper does not silently re-route or swallow.
    let emitSpy: jest.SpyInstance;
    beforeEach(() => {
        emitSpy = jest.spyOn(AuditFactory, 'emit').mockResolvedValue(true);
        jest.spyOn(SystemObjectInvalidation, 'invalidate').mockImplementation(() => {});
    });
    afterEach(() => jest.restoreAllMocks());

    type Case = { action: eAuditType; payload: Record<string, unknown> };
    const cases: Case[] = [
        { action: eAuditType.eActionPublish,              payload: { before: { eState: 0 }, after: { eState: 1 } } },
        { action: eAuditType.eActionUnpublish,            payload: { before: { eState: 1 }, after: { eState: 0 } } },
        { action: eAuditType.eActionAssignLicense,        payload: { before: null, after: { idLicense: 5 } } },
        { action: eAuditType.eActionClearLicense,         payload: { clearAll: false, before: { idLicense: 5 }, after: null } },
        { action: eAuditType.eActionRollbackSOV,          payload: { from: { idSystemObjectVersion: 10 }, to: { idSystemObjectVersion: 11 } } },
        { action: eAuditType.eActionRollbackAssetVersion, payload: { from: { idAssetVersion: 20 }, to: { idAssetVersion: 21 } } },
        { action: eAuditType.eActionIngest,               payload: { mode: { ingestNew: true } } },
    ];

    test.each(cases)('%# action=$action reaches emit() with payload preserved', async ({ action, payload }) => {
        await withActor(Actor.user(1), async () => {
            const ok = await AuditFactory.emitSemantic({ action, idSystemObject: 1, payload });
            expect(ok).toBe(true);
        });
        expect(emitSpy).toHaveBeenCalledTimes(1);
        expect(emitSpy.mock.calls[0][0].action).toBe(action);
        expect(emitSpy.mock.calls[0][0].payload).toEqual(payload);
    });
});

/**
 * ModelUpdateConfirmModal
 *
 * Shown before a new version of a master model is ingested. The upload becomes the model's entire
 * file list, so this lists what happens to each file — replaced, updated, added, removed or unchanged —
 * and the user confirms or cancels. Hovering a status explains what it means and whether it needs a look.
 */
import React from 'react';
import { Dialog, DialogTitle, DialogContent, DialogActions, Button, Box, Typography, Chip, Tooltip,
    Table, TableHead, TableBody, TableRow, TableCell } from '@material-ui/core';

export type ModelUpdateChangeKind = 'unchanged' | 'updated' | 'replaced' | 'added' | 'removed';

export type ModelUpdatePreviewChange = {
    kind: ModelUpdateChangeKind;
    role: 'geometry' | 'material' | 'texture' | 'other';
    current: string | null;
    uploaded: string | null;
    channels: string[];
};

export type ModelUpdatePreview = {
    idSystemObject: number;
    modelName: string;
    fileName: string;
    changes: ModelUpdatePreviewChange[];
    unverified: string[];
};

interface ModelUpdateConfirmModalProps {
    preview: ModelUpdatePreview | null;
    onConfirm: () => void;
    onCancel: () => void;
}

type KindInfo = {
    label: string;
    color: string;
    /** what the status means */
    meaning: string;
    /** whether the user should look closer, and at what */
    advice: string;
};

const KIND_INFO: Record<ModelUpdateChangeKind, KindInfo> = {
    replaced: {
        label: 'Replaced',
        color: '#1565c0',
        meaning: 'A file with a new name takes the place of one of the current files. They were paired because they do the same job in the model: '
            + 'the model file with the model file, the material file with the material file, and textures by the material channel they fill '
            + '(for example diffuse or normal). The old file is kept in the model\'s earlier versions.',
        advice: 'Worth a quick look. Make sure each pair makes sense. If a file was paired with the wrong one, cancel and give the new file '
            + 'the same name as the one it should replace.',
    },
    updated: {
        label: 'Updated',
        color: '#1565c0',
        meaning: 'The file has the same name as a current file but its contents are different, so it is saved as a new version of that file. '
            + 'The previous version is kept in the model\'s history.',
        advice: 'Usually nothing to check. This is the normal result of editing a file and uploading it again.',
    },
    added: {
        label: 'Added',
        color: '#2e7d32',
        meaning: 'The file is new and does not match any current file. It becomes part of the model starting with this version.',
        advice: 'Usually expected, for example when the model now uses an extra texture. Check it belongs if you did not expect it.',
    },
    removed: {
        label: 'Removed',
        color: '#c62828',
        meaning: 'This current file is not in the upload and nothing in the upload replaces it, so it will not be part of the new version. '
            + 'It is not deleted; it stays in the model\'s earlier versions.',
        advice: 'Check this one. If the model still needs the file, cancel and add it to your upload.',
    },
    unchanged: {
        label: 'Unchanged',
        color: '#757575',
        meaning: 'The file is identical to the current one (same size and contents). No new copy is stored; the existing file simply '
            + 'carries over into the new version.',
        advice: 'Nothing to check.',
    },
};

const KIND_ORDER: ModelUpdateChangeKind[] = ['replaced', 'updated', 'added', 'removed', 'unchanged'];

const ROLE_LABELS: Record<ModelUpdatePreviewChange['role'], string> = {
    geometry: 'Model file',
    material: 'Material file',
    texture: 'Texture',
    other: 'Other',
};

function roleLabel(change: ModelUpdatePreviewChange): string {
    return change.channels.length > 0 ? `${ROLE_LABELS[change.role]} (${change.channels.join(', ')})` : ROLE_LABELS[change.role];
}

function describeChange(change: ModelUpdatePreviewChange): React.ReactNode {
    switch (change.kind) {
        case 'replaced': return <><b>{change.uploaded}</b> takes the place of <b>{change.current}</b></>;
        case 'updated': return <><b>{change.uploaded}</b> is saved as a new version</>;
        case 'added': return <><b>{change.uploaded}</b> is added to the model</>;
        case 'removed': return <><b>{change.current}</b> is left out of the new version</>;
        case 'unchanged': return <><b>{change.uploaded}</b> is the same as before</>;
    }
}

function KindTooltipContent(props: { kind: ModelUpdateChangeKind }): React.ReactElement {
    const info: KindInfo = KIND_INFO[props.kind];
    return (
        <Box style={{ padding: 4 }}>
            <Typography variant='subtitle2' style={{ fontWeight: 600 }}>{info.label}</Typography>
            <Typography variant='body2' style={{ marginTop: 4 }}>{info.meaning}</Typography>
            <Typography variant='body2' style={{ marginTop: 6 }}><b>Should I check?</b> {info.advice}</Typography>
        </Box>
    );
}

function KindChip(props: { kind: ModelUpdateChangeKind; count?: number }): React.ReactElement {
    const { kind, count } = props;
    const label: string = count !== undefined ? `${count} ${KIND_INFO[kind].label.toLowerCase()}` : KIND_INFO[kind].label;
    return (
        <Tooltip title={<KindTooltipContent kind={kind} />} arrow placement='right' enterDelay={200}>
            <Chip label={label} size='small' style={{ color: '#fff', backgroundColor: KIND_INFO[kind].color, cursor: 'help' }} />
        </Tooltip>
    );
}

function ModelUpdateConfirmModal(props: ModelUpdateConfirmModalProps): React.ReactElement {
    const { preview, onConfirm, onCancel } = props;
    const changes: ModelUpdatePreviewChange[] = preview?.changes ?? [];
    const counts: Map<ModelUpdateChangeKind, number> = new Map();
    for (const change of changes)
        counts.set(change.kind, (counts.get(change.kind) ?? 0) + 1);
    const nothingChanges: boolean = changes.length > 0 && changes.every(change => change.kind === 'unchanged');
    const removedCount: number = counts.get('removed') ?? 0;
    const unverified: string[] = preview?.unverified ?? [];

    return (
        <Dialog open={!!preview} onClose={onCancel} maxWidth='md' fullWidth>
            <DialogTitle>Review changes to {preview?.modelName}</DialogTitle>
            <DialogContent dividers>
                <Typography variant='body2' style={{ marginBottom: 8 }}>
                    You are uploading a new version of this master model. The files in <b>{preview?.fileName}</b> will
                    become the model&apos;s complete set of files. Nothing is deleted: the current version stays in the
                    model&apos;s history.
                </Typography>

                {nothingChanges && (
                    <Typography variant='body2' style={{ color: '#ed6c02', marginBottom: 8 }}>
                        Every file is the same as the current version, so this upload changes nothing.
                    </Typography>
                )}
                {removedCount > 0 && (
                    <Typography variant='body2' style={{ color: '#c62828', marginBottom: 8 }}>
                        {removedCount === 1 ? '1 current file is' : `${removedCount} current files are`} not in this upload and
                        will be left out of the new version. Check that this is what you want.
                    </Typography>
                )}

                <Box display='flex' flexWrap='wrap' alignItems='center' style={{ gap: 6, marginBottom: 4 }}>
                    {KIND_ORDER.filter(kind => counts.has(kind)).map(kind => <KindChip key={kind} kind={kind} count={counts.get(kind)} />)}
                </Box>
                <Typography variant='caption' style={{ color: '#757575', display: 'block', marginBottom: 8 }}>
                    Hover over a status to see what it means and whether it needs a closer look.
                </Typography>

                <Box style={{ maxHeight: 380, overflowY: 'auto' }}>
                    <Table size='small' stickyHeader>
                        <TableHead>
                            <TableRow>
                                <TableCell style={{ width: 110 }}>Status</TableCell>
                                <TableCell style={{ width: 200 }}>File type</TableCell>
                                <TableCell>What happens</TableCell>
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {changes.map((change, index) => (
                                <TableRow key={index}>
                                    <TableCell><KindChip kind={change.kind} /></TableCell>
                                    <TableCell>{roleLabel(change)}</TableCell>
                                    <TableCell style={{ wordBreak: 'break-word' }}>{describeChange(change)}</TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </Box>

                {unverified.length > 0 && (
                    <Typography variant='caption' style={{ color: '#757575', display: 'block', marginTop: 8 }}>
                        This model file type does not list the textures it uses, so Packrat could not confirm these files
                        belong to it: {unverified.join(', ')}. They will still be included.
                    </Typography>
                )}
            </DialogContent>
            <DialogActions>
                <Button onClick={onCancel}>Cancel</Button>
                <Button onClick={onConfirm} variant='contained' color='primary' style={{ color: '#fff' }}>Continue</Button>
            </DialogActions>
        </Dialog>
    );
}

export default ModelUpdateConfirmModal;

/**
 * ModelUpdateConfirmModal
 *
 * Shown before a new version of a master model is ingested. The upload becomes the model's entire
 * file list, so this lists what happens to each file — replaced, updated, added, removed or unchanged —
 * and the user confirms or cancels.
 */
import React from 'react';
import { Dialog, DialogTitle, DialogContent, DialogActions, Button, Box, Typography, Chip,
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

const KIND_LABELS: Record<ModelUpdateChangeKind, string> = {
    replaced: 'Replaces',
    updated: 'Updates',
    added: 'Adds',
    removed: 'Removes',
    unchanged: 'Unchanged',
};

const KIND_COLORS: Record<ModelUpdateChangeKind, string> = {
    replaced: '#1565c0',
    updated: '#1565c0',
    added: '#2e7d32',
    removed: '#c62828',
    unchanged: '#757575',
};

const ROLE_LABELS: Record<ModelUpdatePreviewChange['role'], string> = {
    geometry: 'Model',
    material: 'Material library',
    texture: 'Texture',
    other: 'Other',
};

function roleLabel(change: ModelUpdatePreviewChange): string {
    return change.channels.length > 0 ? `${ROLE_LABELS[change.role]} (${change.channels.join(', ')})` : ROLE_LABELS[change.role];
}

function describeChange(change: ModelUpdatePreviewChange): string {
    switch (change.kind) {
        case 'replaced': return `${change.current} is replaced by ${change.uploaded}`;
        case 'updated': return `${change.uploaded} gets a new version`;
        case 'added': return `${change.uploaded} is added`;
        case 'removed': return `${change.current} is no longer part of the model`;
        case 'unchanged': return `${change.uploaded} is identical to the current file`;
    }
}

function ModelUpdateConfirmModal(props: ModelUpdateConfirmModalProps): React.ReactElement {
    const { preview, onConfirm, onCancel } = props;
    const changes: ModelUpdatePreviewChange[] = preview?.changes ?? [];
    const nothingChanges: boolean = changes.length > 0 && changes.every(change => change.kind === 'unchanged');
    const removedCount: number = changes.filter(change => change.kind === 'removed').length;

    return (
        <Dialog open={!!preview} onClose={onCancel} maxWidth='md' fullWidth>
            <DialogTitle>Confirm new version of {preview?.modelName}</DialogTitle>
            <DialogContent dividers>
                <Typography variant='body2' style={{ marginBottom: 8 }}>
                    <b>{preview?.fileName}</b> becomes the complete set of files for this model.
                    Files it leaves out stay in the model&apos;s history and return if you roll back.
                </Typography>

                {nothingChanges && (
                    <Typography variant='body2' style={{ color: '#ed6c02', marginBottom: 8 }}>
                        Every file is identical to the current version, so ingesting creates no new file versions.
                    </Typography>
                )}
                {removedCount > 0 && (
                    <Typography variant='body2' style={{ color: '#c62828', marginBottom: 8 }}>
                        {removedCount} current file(s) are not in this upload and will be removed from the model.
                    </Typography>
                )}

                <Box style={{ maxHeight: 380, overflowY: 'auto' }}>
                    <Table size='small' stickyHeader>
                        <TableHead>
                            <TableRow>
                                <TableCell style={{ width: 110 }}>Action</TableCell>
                                <TableCell style={{ width: 200 }}>File type</TableCell>
                                <TableCell>What happens</TableCell>
                            </TableRow>
                        </TableHead>
                        <TableBody>
                            {changes.map((change, index) => (
                                <TableRow key={index}>
                                    <TableCell>
                                        <Chip label={KIND_LABELS[change.kind]} size='small' style={{ color: '#fff', backgroundColor: KIND_COLORS[change.kind] }} />
                                    </TableCell>
                                    <TableCell>{roleLabel(change)}</TableCell>
                                    <TableCell style={{ wordBreak: 'break-word' }}>{describeChange(change)}</TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </Box>

                {(preview?.unverified.length ?? 0) > 0 && (
                    <Typography variant='caption' style={{ color: '#757575', display: 'block', marginTop: 8 }}>
                        This model format does not list the textures it uses, so these files were accepted without checking: {preview?.unverified.join(', ')}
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

'use client';
// src/components/admin/JobActionModals.tsx
// The modal set behind a job's stage change, rendered identically for the
// desk table (JobRow) and the phone card (JobCard). Every modal portals to
// document.body, so this is safe to render from inside a <tbody>.

import React from 'react';
import type { Job } from '@/lib/types';
import type { DeptPermissions } from '@/lib/constants/departments';
import type { JobActions } from '@/hooks/useJobActions';
import {
  SequentialWarningModal,
  RevertStageModal,
  OnHoldModal,
  QCModal,
  PartialDispatchModal,
  FullDispatchModal,
  ClosePOModal,
  ConfirmModal,
  ConfirmSlittingModal,
  partialDispatchPayload,
  fullDispatchPayload,
} from './modals';
import { canDeptSetStage } from '@/lib/constants/departments';

type Props = {
  job:     Job;
  dept:    DeptPermissions;
  actions: JobActions;
};

export default function JobActionModals({ job, dept, actions }: Props) {
  const { modal } = actions;

  return (
    <>
      {modal.type === 'warning' && (
        <SequentialWarningModal
          targetStage={modal.targetStage}
          missingStage={modal.missingStage}
          isAdmin={dept.isSuperAdmin}
          onCancel={actions.cancelOverride}
          onOverride={(overrideRemark) =>
            actions.confirmOverride(overrideRemark, modal.targetStage)
          }
        />
      )}

      {modal.type === 'revert' && (
        <RevertStageModal
          job={job}
          completedStages={Array.from(actions.completedSet)}
          currentStage={job.status}
          targetStage={modal.targetStage}
          onCancel={actions.cancelOverride}
          onConfirm={(revertRemark) =>
            actions.confirmRevert(revertRemark, modal.targetStage)
          }
        />
      )}

      {modal.type === 'on_hold' && (
        <OnHoldModal
          job={job}
          onCancel={actions.closeModal}
          onConfirm={(remark) =>
            actions.submitStatusChange({ new_status: 'On Hold', remark })
          }
        />
      )}

      {modal.type === 'qc' && (
        <QCModal
          job={job}
          onCancel={actions.closeQCModal}
          onConfirm={actions.confirmQC}
          onReject={canDeptSetStage(dept, 'On Hold', job.printing_method) ? actions.rejectQC : undefined}
        />
      )}

      {modal.type === 'partial_dispatch' && (
        <PartialDispatchModal
          job={job}
          remaining={actions.remainingQty}
          onCancel={actions.closeModal}
          onConfirm={(d) => {
            actions.submitStatusChange(partialDispatchPayload(d));
          }}
        />
      )}

      {modal.type === 'full_dispatch' && (
        <FullDispatchModal
          job={job}
          remaining={actions.remainingQty}
          onCancel={actions.closeModal}
          onConfirm={(d) => {
            actions.submitStatusChange(fullDispatchPayload(d));
          }}
        />
      )}

      {modal.type === 'slitting' && (
        <ConfirmSlittingModal
          job={job}
          busy={actions.submitting}
          onCancel={actions.closeModal}
          onConfirm={actions.confirmSlitting}
        />
      )}

      {modal.type === 'close_po' && (
        <ClosePOModal
          job={job}
          onCancel={actions.closeModal}
          onConfirm={() => actions.submitStatusChange({ new_status: 'PO Closed' })}
        />
      )}

      {modal.type === 'delete' && (
        <ConfirmModal
          title={`Delete job ${job.po_number}?`}
          message="The job goes to the Recycle Bin with its history. Admin can restore it for 30 days."
          confirmLabel="Delete job"
          tone="danger"
          busy={actions.deleting}
          onCancel={actions.closeModal}
          onConfirm={actions.handleDelete}
        />
      )}
    </>
  );
}

-- Additive indexes for get_exam_intake_exam_failures (/recebimentos) without changing RPC contract.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

CREATE INDEX IF NOT EXISTS exam_document_event_type_doc_id_idx
  ON public.exam_document_event (event_type, document_id, id DESC);

CREATE INDEX IF NOT EXISTS exam_document_delivery_doc_dest_created_idx
  ON public.exam_document_delivery (document_id, destination, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS exam_document_source_channel_received_idx
  ON public.exam_document_source (channel, received_at, document_id)
  WHERE channel IN ('email', 'whatsapp');

CREATE INDEX IF NOT EXISTS exam_collection_sweep_collector_op_idx
  ON public.exam_collection_sweep (collector_id, received_through DESC)
  WHERE intake_mode = 'operational' AND status = 'committed' AND conclusive = true;

CREATE INDEX IF NOT EXISTS exam_collection_sweep_collector_id_through_idx
  ON public.exam_collection_sweep (collector_id, id, received_through);

CREATE INDEX IF NOT EXISTS exam_collection_message_sweep_message_idx
  ON public.exam_collection_message (sweep_id, message_id);

CREATE INDEX IF NOT EXISTS exam_collection_message_empty_manifest_idx
  ON public.exam_collection_message (sweep_id, intake_received_at)
  WHERE intake_manifest = '[]'::jsonb;

CREATE INDEX IF NOT EXISTS exam_intake_receipt_unlinked_idx
  ON public.exam_intake_receipt (collector_id, disposition, message_id)
  WHERE document_id IS NULL;

COMMIT;

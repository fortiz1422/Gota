-- Carga con botón de acción: marca de confirmación automática y cuenta por defecto por dispositivo.
alter table public.shared_receipts
  add column if not exists auto_confirmed boolean not null default false;

alter table public.device_access_tokens
  add column if not exists default_account_id uuid
  references public.accounts(id) on delete set null;

-- Allow the new canonical category for new or explicitly edited merchant aliases.
-- No expense, alias, or profile records are updated by this migration.
begin;
set local lock_timeout = '5s';

alter table public.counterparty_profiles
  drop constraint counterparty_profiles_default_category_check,
  add constraint counterparty_profiles_default_category_check
  check (default_category is null or default_category in (
    'Supermercado', 'Alimentos', 'Restaurantes', 'Delivery', 'Kiosco y Varios',
    'Casa/Mantenimiento', 'Muebles y Hogar', 'Servicios del Hogar',
    'Auto/Combustible', 'Auto/Mantenimiento', 'Transporte', 'Salud', 'Farmacia',
    'Educación', 'Ropa e Indumentaria', 'Cuidado Personal', 'Suscripciones',
    'Regalos', 'Transferencias Familiares', 'Entretenimiento', 'Vacaciones',
    'Mascotas', 'Hijos', 'Cargos Bancarios', 'Otros', 'Almuerzos de oficina', 'Pago de Tarjetas'
  ));

commit;

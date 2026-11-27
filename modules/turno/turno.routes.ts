import { Router } from 'express';

import {
  getTurnos,
  getTurnosDisponibles,
  createTurno,
  updateTurno,
  deleteTurno,
  marcarAtendido,
  getTurnoById,
  getDisponibilidadMes,
  getTurnosPendientesHistoricos,
  cancelarTurno,
  getMisTurnos,
  getMiTurnoById,
} from './turno.controller';

import { CreateTurnoSchema, UpdateTurnoSchema } from './dtos/turno.schema';
import { validarSchema } from '../../middlewares/validarDatos.middleware';
import { verificarTurnoValido } from '../../middlewares/verificarTurnoValido.middleware';
import {
  autenticar,
  permitirRoles,
  asignarPacienteAutenticado,
  resolverMedicoAutenticado,
} from '../../middlewares/autenticar.middleware';

const router = Router();

const personalYLectura = ['ADMIN', 'RECEPCIONISTA', 'MEDICO'] as const;
const puedeAdministrarTurnos = ['ADMIN', 'RECEPCIONISTA', 'MEDICO'] as const;
const cualquierRol = ['ADMIN', 'RECEPCIONISTA', 'MEDICO', 'PACIENTE'] as const;

// Rutas propias del paciente logueado (deben ir antes de /:id)
router.get('/mis-turnos', autenticar, permitirRoles('PACIENTE'), getMisTurnos);
router.get('/mis-turnos/:id', autenticar, permitirRoles('PACIENTE'), getMiTurnoById);
router.post(
  '/mis-turnos',
  autenticar,
  permitirRoles('PACIENTE'),
  asignarPacienteAutenticado,
  validarSchema(CreateTurnoSchema),
  verificarTurnoValido,
  createTurno
);

// Consulta de agenda y disponibilidad: resuelve medicoId si el rol es MEDICO.
router.get(
  '/disponibles',
  autenticar,
  permitirRoles(...cualquierRol),
  resolverMedicoAutenticado,
  getTurnosDisponibles
);
router.get(
  '/disponibilidad-mes',
  autenticar,
  permitirRoles(...cualquierRol),
  resolverMedicoAutenticado,
  getDisponibilidadMes
);

// Panel administrativo de pendientes historicos.
router.get(
  '/pendientes-historicos',
  autenticar,
  permitirRoles('ADMIN', 'RECEPCIONISTA'),
  getTurnosPendientesHistoricos
);

// Lectura general: MEDICO filtra por su ficha y PACIENTE filtra por su propia ficha.
router.get(
  '/',
  autenticar,
  permitirRoles(...cualquierRol),
  resolverMedicoAutenticado,
  getTurnos
);
router.get(
  '/:id',
  autenticar,
  permitirRoles(...personalYLectura),
  resolverMedicoAutenticado,
  getTurnoById
);

// Crear, reprogramar, cancelar y eliminar.
router.post(
  '/',
  autenticar,
  permitirRoles(...cualquierRol),
  validarSchema(CreateTurnoSchema),
  verificarTurnoValido,
  createTurno
);
router.put(
  '/:id',
  autenticar,
  permitirRoles(...puedeAdministrarTurnos),
  validarSchema(UpdateTurnoSchema),
  updateTurno
);
router.delete(
  '/:id',
  autenticar,
  permitirRoles(...puedeAdministrarTurnos),
  deleteTurno
);
router.patch(
  '/:id/cancelar',
  autenticar,
  permitirRoles(...puedeAdministrarTurnos),
  cancelarTurno
);

// El medico cierra la atencion de un turno propio.
router.patch(
  '/:id/atendido',
  autenticar,
  permitirRoles(...personalYLectura),
  resolverMedicoAutenticado,
  marcarAtendido
);

export default router;

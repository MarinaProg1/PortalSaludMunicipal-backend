import mongoose, { Types, type PopulateOptions } from 'mongoose';
import type { Request, Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';
import { EstadoTurno } from './enum/estadoTurno.enum';
import { Turno } from './turno.models';
import { ICreateTurnoDTO, IQueryUrgencia, IUpdateTurnoDTO } from './dtos/turno.schema';
import { respuestaEstandar } from '../../utils/respuestaEstandar';
import { DiasSemana } from '../horarioAtencion/enum/diasSemana.enum';
import { HorarioAtencion } from '../horarioAtencion/horarioAtencion.models';
import { ExcepcionAgenda } from '../excepcionAgenda/excepcionAgenda.models';
import { TipoExcepcion } from '../excepcionAgenda/enum/tipoExcepcion.enum';
import { IExcepcionAgenda } from '../excepcionAgenda/types/excepcionAgenda.interface';
import Paciente from '../paciente/paciente.models';
import { ConsultaMedica } from '../consultamedica/consultamedica.models';
import type { RequestAutenticado } from '../../middlewares/autenticar.middleware';
import { obtenerMedicoId } from '../../utils/medicoScope';
import {
  errorParametrosPaginacion,
  obtenerParametrosPaginacion,
  respuestaPaginada,
} from '../../utils/paginacion';

const DIAS_MAPA: Record<number, DiasSemana> = {
  0: DiasSemana.DOMINGO,
  1: DiasSemana.LUNES,
  2: DiasSemana.MARTES,
  3: DiasSemana.MIERCOLES,
  4: DiasSemana.JUEVES,
  5: DiasSemana.VIERNES,
  6: DiasSemana.SABADO,
};

const ESTADOS_CERRADOS: readonly EstadoTurno[] = [
  EstadoTurno.ATENDIDO,
  EstadoTurno.FINALIZADO,
  EstadoTurno.CANCELADO,
];

// Función fecha del día de hoy en formato YYYY-MM-DD
const obtenerFechaHoyStr = (): string => {
  const hoyObj = new Date();
  const anio = hoyObj.getFullYear();
  const mes = String(hoyObj.getMonth() + 1).padStart(2, '0');
  const dia = String(hoyObj.getDate()).padStart(2, '0');
  return `${anio}-${mes}-${dia}`;
};

const estaVencido = (turno: { fecha: Date | string; hora?: string; estado?: string }): boolean => {
  const estado = String(turno.estado || '').toLowerCase();
  if (estado !== EstadoTurno.PENDIENTE && estado !== EstadoTurno.CONFIRMADO) {
    return false;
  }

  const fechaTurnoStr = new Date(turno.fecha).toISOString().slice(0, 10);
  const hoyStr = obtenerFechaHoyStr();

  if (fechaTurnoStr < hoyStr) return true;
  if (fechaTurnoStr > hoyStr) return false;

  const ahora = new Date();
  const horaActual = `${String(ahora.getHours()).padStart(2, '0')}:${String(ahora.getMinutes()).padStart(2, '0')}`;
  return String(turno.hora || '') < horaActual;
};

// Función auxiliar para generar todos los horarios posibles de un bloque
const generarSlots = (horaInicio: string, horaFin: string, duracionMinutos: number): string[] => {
  const slots: string[] = [];
  const [hInicio = 0, mInicio = 0] = horaInicio.split(':').map(Number);
  const [hFin = 0, mFin = 0] = horaFin.split(':').map(Number);

  let minutosActuales = hInicio * 60 + mInicio;
  const minutosFin = hFin * 60 + mFin;

  while (minutosActuales < minutosFin) {
    const horaStr = String(Math.floor(minutosActuales / 60)).padStart(2, '0');
    const minStr = String(minutosActuales % 60).padStart(2, '0');
    slots.push(`${horaStr}:${minStr}`);
    minutosActuales += duracionMinutos;
  }
  return slots;
};

const esObjectIdHexValido = (valor: unknown): valor is string => {
  return (
    typeof valor === 'string' &&
    /^[0-9a-fA-F]{24}$/.test(valor.trim()) &&
    Types.ObjectId.isValid(valor.trim())
  );
};

const poblarPacientesSiCorresponde = async (
  turnosDocs: any[],
  populateConfig: PopulateOptions | PopulateOptions[]
) => {
  if (!Array.isArray(turnosDocs) || turnosDocs.length === 0) return;

  const turnosConId = turnosDocs.filter((t) => {
    const pac = t?.paciente;
    if (!pac || typeof pac === 'string') return false;
    if (pac instanceof Types.ObjectId) return true;
    return esObjectIdHexValido(String(pac));
  });

  if (turnosConId.length > 0) {
    await Paciente.populate(turnosConId, populateConfig);
  }
};

const formatearTurnoConPaciente = (turnoDoc: any) => {
  const obj = typeof turnoDoc?.toObject === 'function' ? turnoDoc.toObject() : { ...turnoDoc };
  const pacienteTexto =
    typeof obj.pacienteTexto === 'string' && obj.pacienteTexto.trim()
      ? obj.pacienteTexto.trim()
      : null;

  if (typeof obj.paciente === 'string' && obj.paciente.trim()) {
    obj.pacienteNombre = obj.paciente.trim();
    obj.esUrgencia = Boolean(obj.esUrgencia) || true;
  } else if (pacienteTexto && !obj.paciente) {
    obj.paciente = pacienteTexto;
    obj.pacienteNombre = pacienteTexto;
    obj.esUrgencia = Boolean(obj.esUrgencia) || true;
  } else if (obj.paciente && typeof obj.paciente === 'object') {
    const ape = obj.paciente.apellido || '';
    const nom = obj.paciente.nombre || '';
    obj.pacienteNombre = `${ape}${ape && nom ? ', ' : ''}${nom}`.trim() || 'Paciente';
  }

  return obj;
};

// Aplica filtro de paciente cuando el usuario autenticado tiene rol PACIENTE.
const resolverFiltroPacienteSiCorresponde = async (
  req: Request,
  filtro: Record<string, any>
): Promise<boolean> => {
  const usuario = (req as unknown as RequestAutenticado).usuario;
  const rol = String(usuario?.rol || '').toUpperCase();

  if (rol !== 'PACIENTE') {
    return true;
  }

  if (!usuario?.email) {
    return false;
  }

  const pacienteDoc = await Paciente.findOne({
    email: String(usuario.email).toLowerCase(),
  }).select('_id');

  if (!pacienteDoc) {
    return false;
  }

  filtro.paciente = pacienteDoc._id;
  return true;
};

const getTurnos = async (
  req: Request<
    ParamsDictionary,
    unknown,
    unknown,
    {
      id?: string;
      especialidad?: string;
      medico?: string;
      fecha?: string;
      historico?: string;
      page?: string;
      limit?: string;
    }
  >,
  res: Response
) => {
  try {
    const paginacion = obtenerParametrosPaginacion(req.query);
    if (!paginacion) return respuestaEstandar(res, 400, false, errorParametrosPaginacion);

    const { id, especialidad, medico, fecha, historico } = req.query;
    const medicoAutenticadoId = obtenerMedicoId(req);

    const filtro: Record<string, any> = { activo: true };

    if (id) {
      if (!Types.ObjectId.isValid(id)) {
        return respuestaEstandar(res, 400, false, 'ID de turno inválido');
      }
      filtro._id = new Types.ObjectId(id);
    }

    const pacienteValido = await resolverFiltroPacienteSiCorresponde(req, filtro);
    if (!pacienteValido) {
      return respuestaEstandar(
        res,
        404,
        false,
        'No se encontró la ficha de paciente asociada a tu usuario'
      );
    }

    if (especialidad) {
      if (!Types.ObjectId.isValid(especialidad)) {
        return respuestaEstandar(res, 400, false, 'ID de especialidad inválido');
      }
      filtro.especialidad = new Types.ObjectId(especialidad);
    }

    if (medicoAutenticadoId) {
      if (!Types.ObjectId.isValid(medicoAutenticadoId)) {
        return respuestaEstandar(res, 400, false, 'ID de médico inválido');
      }
      filtro.medico = new Types.ObjectId(medicoAutenticadoId);
    } else if (medico) {
      if (!Types.ObjectId.isValid(medico)) {
        return respuestaEstandar(res, 400, false, 'ID de médico inválido');
      }
      filtro.medico = new Types.ObjectId(medico);
    }

    if (fecha) {
      const inicioDia = new Date(`${fecha}T00:00:00.000Z`);
      const finDia = new Date(`${fecha}T23:59:59.999Z`);
      filtro.fecha = { $gte: inicioDia, $lte: finDia };
    } else if (historico !== 'true') {
      const hoyStr = obtenerFechaHoyStr();
      const inicioHoy = new Date(`${hoyStr}T00:00:00.000Z`);
      filtro.fecha = { $gte: inicioHoy };
    }

    const pacientePopulate: PopulateOptions = {
      path: 'paciente',
      select: 'nombre apellido obraSocial',
      populate: {
        path: 'obraSocial',
        select: 'razonSocial',
      },
    };

    const [turnosRaw, total] = await Promise.all([
      Turno.find(filtro)
        .populate('medico', 'nombre apellido')
        .populate('especialidad', 'nombre')
        .sort({ fecha: 1, hora: 1 })
        .skip(paginacion.skip)
        .limit(paginacion.limit),
      Turno.countDocuments(filtro),
    ]);

    await poblarPacientesSiCorresponde(turnosRaw, pacientePopulate);

    const turnoIds = turnosRaw.map((t) => t._id);
    const consultasAsociadas =
      turnoIds.length > 0
        ? await ConsultaMedica.find({ turno: { $in: turnoIds }, activo: true }).select('turno')
        : [];
    const turnosConConsulta = new Set(consultasAsociadas.map((c) => String(c.turno)));

    const turnos = turnosRaw.map((doc) => {
      const formateado = formatearTurnoConPaciente(doc);
      const tieneConsulta = turnosConConsulta.has(String(doc._id));
      const estadoActual = String(formateado.estado || '').toLowerCase() as EstadoTurno;
      const estadoEfectivo =
        tieneConsulta &&
        estadoActual !== EstadoTurno.ATENDIDO &&
        estadoActual !== EstadoTurno.FINALIZADO
          ? EstadoTurno.ATENDIDO
          : estadoActual || EstadoTurno.PENDIENTE;

      return {
        ...formateado,
        estado: estadoEfectivo,
        tieneConsulta,
        vencido: estaVencido({ ...formateado, estado: estadoEfectivo }),
      };
    });

    return respuestaPaginada(
      res,
      200,
      'Turnos obtenidos exitosamente',
      turnos,
      paginacion.page,
      paginacion.limit,
      total
    );
  } catch (error: any) {
    console.error('Error en getTurnos:', error);
    return respuestaEstandar(res, 500, false, 'Error interno del servidor', error.message);
  }
};

const getTurnoById = async (req: Request<{ id: string }>, res: Response) => {
  try {
    const { id } = req.params;
    const medicoId = obtenerMedicoId(req);

    const pacientePopulate: PopulateOptions = {
      path: 'paciente',
      select: 'nombre apellido dni telefono obraSocial',
      populate: {
        path: 'obraSocial',
        select: 'razonSocial',
      },
    };

    const filtro: Record<string, any> = { _id: id };
    if (medicoId) {
      filtro.medico = new Types.ObjectId(medicoId);
    }

    const turno = await Turno.findOne(filtro)
      .populate('medico', 'nombre apellido')
      .populate('especialidad', 'nombre');

    if (!turno) {
      return respuestaEstandar(res, 404, false, `Turno no encontrado con ID ${id}`);
    }

    await poblarPacientesSiCorresponde([turno], pacientePopulate);
    const turnoFormateado = formatearTurnoConPaciente(turno);

    const consultaExistente = await ConsultaMedica.findOne({
      turno: turno._id,
      activo: true,
    }).select('_id');

    const tieneConsulta = Boolean(consultaExistente);
    const estadoActual = String(turno.estado || '').toLowerCase() as EstadoTurno;
    const estadoEfectivo =
      tieneConsulta &&
      estadoActual !== EstadoTurno.ATENDIDO &&
      estadoActual !== EstadoTurno.FINALIZADO
        ? EstadoTurno.ATENDIDO
        : estadoActual || EstadoTurno.PENDIENTE;

    return respuestaEstandar(res, 200, true, 'Turno obtenido exitosamente', {
      ...turnoFormateado,
      estado: estadoEfectivo,
      tieneConsulta,
      vencido: estaVencido({ ...turnoFormateado, estado: estadoEfectivo }),
    });
  } catch (error: any) {
    return respuestaEstandar(res, 400, false, 'ID con formato inválido', error.message);
  }
};

const getTurnosDisponibles = async (req: Request, res: Response) => {
  try {
    const medicoScopeId = obtenerMedicoId(req);
    const { medico: medicoQuery, fecha } = req.query as { medico?: string; fecha?: string };
    const medico = medicoScopeId || medicoQuery;

    if (!medico || !fecha) {
      return respuestaEstandar(res, 400, false, 'El ID del médico y la fecha son obligatorios', null);
    }

    if (!Types.ObjectId.isValid(medico)) {
      return respuestaEstandar(res, 400, false, 'El ID del médico no es válido', null);
    }

    const fechaObjTurno = new Date(fecha as string | Date);

    if (isNaN(fechaObjTurno.getTime())) {
      return respuestaEstandar(res, 400, false, 'El formato de la fecha no es válido.');
    }

    const anioT = fechaObjTurno.getUTCFullYear();
    const mesT = String(fechaObjTurno.getUTCMonth() + 1).padStart(2, '0');
    const diaT = String(fechaObjTurno.getUTCDate()).padStart(2, '0');

    const fechaTurnoStr = `${anioT}-${mesT}-${diaT}`;
    const hoyStr = obtenerFechaHoyStr();

    if (fechaTurnoStr < hoyStr) {
      return respuestaEstandar(res, 400, false, 'No se pueden consultar disponibilidades de fechas pasadas.');
    }

    const inicioDia = new Date(`${fechaTurnoStr}T00:00:00.000Z`);
    const finDia = new Date(`${fechaTurnoStr}T23:59:59.999Z`);

    const fechaObj = new Date(`${fechaTurnoStr}T00:00:00Z`);
    const diaNombre: DiasSemana | undefined = DIAS_MAPA[fechaObj.getUTCDay()];

    if (!diaNombre) {
      return respuestaEstandar(res, 400, false, 'La fecha proporcionada no es válida', null);
    }

    const excepcionDia = await ExcepcionAgenda.findOne<IExcepcionAgenda>({
      medico,
      fecha: { $gte: inicioDia, $lte: finDia },
      activo: true,
    });

    let todosLosSlots: string[] = [];
    let duracionTurno = 30;

    if (excepcionDia) {
      const motivoExcepcion = excepcionDia.motivo || '';

      if (excepcionDia.tipo === TipoExcepcion.BLOQUEO_TOTAL) {
        return respuestaEstandar(res, 200, true, `El médico no atiende este día: ${motivoExcepcion}`, {
          fecha: fechaTurnoStr,
          horariosDisponibles: [],
        });
      } else if (
        excepcionDia.tipo === TipoExcepcion.MODIFICACION_HORARIO &&
        excepcionDia.horaInicio &&
        excepcionDia.horaFin
      ) {
        duracionTurno = excepcionDia.duracionTurnoMinutos || 30;
        todosLosSlots = generarSlots(excepcionDia.horaInicio, excepcionDia.horaFin, duracionTurno);
      }
    } else {
      const horariosAtencion = await HorarioAtencion.find({
        medico: new Types.ObjectId(medico),
        diaSemana: diaNombre,
        activo: true,
      });

      if (!horariosAtencion || horariosAtencion.length === 0) {
        return respuestaEstandar(res, 200, true, 'El médico no atiende en el día seleccionado', {
          horariosDisponibles: [],
        });
      }

      horariosAtencion.forEach((bloque) => {
        duracionTurno = bloque.duracionTurnoMinutos;
        const slotsBloque = generarSlots(bloque.horaInicio, bloque.horaFin, bloque.duracionTurnoMinutos);
        todosLosSlots = todosLosSlots.concat(slotsBloque);
      });
    }

    const turnosOcupados = await Turno.find({
      medico: new Types.ObjectId(medico),
      fecha: { $gte: inicioDia, $lte: finDia },
      activo: true,
      estado: { $ne: EstadoTurno.CANCELADO },
    });

    const horasOcupadas = turnosOcupados.map((t) => t.hora);
    const horariosLibres = todosLosSlots.filter((slot) => !horasOcupadas.includes(slot));

    return respuestaEstandar(res, 200, true, 'Disponibilidad obtenida exitosamente', {
      fecha: fechaTurnoStr,
      diaSemana: diaNombre,
      duracionTurnoMinutos: duracionTurno,
      todosLosSlots,
      horariosDisponibles: horariosLibres,
    });
  } catch (error: unknown) {
    const err = error as Error;
    return respuestaEstandar(res, 500, false, 'Error al calcular los turnos disponibles', err.message);
  }
};

const getDisponibilidadMes = async (req: Request, res: Response) => {
  try {
    const medicoScopeId = obtenerMedicoId(req);
    const { medico: medicoQuery, anio, mes } = req.query as {
      medico?: string;
      anio?: string;
      mes?: string;
    };
    const medico = medicoScopeId || medicoQuery;

    if (!medico || !anio || !mes) {
      return respuestaEstandar(res, 400, false, 'Faltan parámetros obligatorios (medico, anio, mes)', null);
    }

    if (!Types.ObjectId.isValid(medico)) {
      return respuestaEstandar(res, 400, false, 'El ID del médico no es válido', null);
    }

    const anioNum = parseInt(anio, 10);
    const mesNum = parseInt(mes, 10);

    if (isNaN(anioNum) || isNaN(mesNum) || mesNum < 1 || mesNum > 12) {
      return respuestaEstandar(res, 400, false, 'Año o mes con formato inválido', null);
    }

    const totalDias = new Date(anioNum, mesNum, 0).getDate();
    const diasDisponibilidad = [];

    const horariosAtencion = await HorarioAtencion.find({ medico: new Types.ObjectId(medico), activo: true });
    const hoyStr = obtenerFechaHoyStr();

    for (let dia = 1; dia <= totalDias; dia++) {
      const mesStr = String(mesNum).padStart(2, '0');
      const diaStr = String(dia).padStart(2, '0');
      const fechaStr = `${anioNum}-${mesStr}-${diaStr}`;

      if (fechaStr < hoyStr) {
        diasDisponibilidad.push({ fecha: fechaStr, diaNum: dia, tieneDisponibilidad: false, totalLibres: 0 });
        continue;
      }

      const inicioDia = new Date(`${fechaStr}T00:00:00.000Z`);
      const finDia = new Date(`${fechaStr}T23:59:59.999Z`);

      const fechaObj = new Date(`${fechaStr}T00:00:00Z`);
      const diaNombre = DIAS_MAPA[fechaObj.getUTCDay()];

      const excepcionDia = await ExcepcionAgenda.findOne<IExcepcionAgenda>({
        medico,
        fecha: { $gte: inicioDia, $lte: finDia },
        activo: true,
      });

      let slotsTeoricos: string[] = [];

      if (excepcionDia) {
        if (excepcionDia.tipo === TipoExcepcion.BLOQUEO_TOTAL) {
          diasDisponibilidad.push({ fecha: fechaStr, diaNum: dia, tieneDisponibilidad: false, totalLibres: 0 });
          continue;
        } else if (
          excepcionDia.tipo === TipoExcepcion.MODIFICACION_HORARIO &&
          excepcionDia.horaInicio &&
          excepcionDia.horaFin
        ) {
          const duracion = excepcionDia.duracionTurnoMinutos || 30;
          slotsTeoricos = generarSlots(excepcionDia.horaInicio, excepcionDia.horaFin, duracion);
        }
      } else {
        const bloquesDia = horariosAtencion.filter((h) => h.diaSemana === diaNombre);
        bloquesDia.forEach((bloque) => {
          const slotsBloque = generarSlots(bloque.horaInicio, bloque.horaFin, bloque.duracionTurnoMinutos);
          slotsTeoricos = slotsTeoricos.concat(slotsBloque);
        });
      }

      if (slotsTeoricos.length === 0) {
        diasDisponibilidad.push({ fecha: fechaStr, diaNum: dia, tieneDisponibilidad: false, totalLibres: 0 });
        continue;
      }

      const turnosOcupados = await Turno.find({
        medico: new Types.ObjectId(medico),
        fecha: { $gte: inicioDia, $lte: finDia },
        activo: true,
        estado: { $ne: EstadoTurno.CANCELADO },
      });

      const horasOcupadas = turnosOcupados.map((t) => t.hora);
      const slotsLibres = slotsTeoricos.filter((slot) => !horasOcupadas.includes(slot));

      diasDisponibilidad.push({
        fecha: fechaStr,
        diaNum: dia,
        tieneDisponibilidad: slotsLibres.length > 0,
        totalLibres: slotsLibres.length,
      });
    }
    return respuestaEstandar(res, 200, true, 'Disponibilidad mensual obtenida exitosamente', diasDisponibilidad);
  } catch (error: unknown) {
    const err = error as Error;
    return respuestaEstandar(res, 500, false, 'Error al calcular la disponibilidad mensual', err.message);
  }
};

const createTurno = async (
  req: Request<unknown, unknown, ICreateTurnoDTO, IQueryUrgencia>,
  res: Response
) => {
  try {
    const esUrgente = req.query.urgencia === 'true';
    const { fecha, paciente, medico, hora } = req.body;
    const observaciones = (req.body.observaciones || '').trim();

    if (!fecha || !paciente || !medico) {
      return respuestaEstandar(
        res,
        400,
        false,
        'La fecha, el médico y el paciente son obligatorios para registrar un turno.'
      );
    }

    const pacienteTextoRaw = typeof paciente === 'string' ? paciente.trim() : '';
    const esObjectId = esObjectIdHexValido(paciente);

    if (!esUrgente && !esObjectId) {
      return respuestaEstandar(res, 400, false, 'El ID del paciente no es válido para un turno programado.');
    }

    if (esUrgente && !pacienteTextoRaw) {
      return respuestaEstandar(
        res,
        400,
        false,
        'Debe indicar el paciente o referencia para el turno urgente.'
      );
    }

    // Si es urgencia y no vino hora, tomamos la hora actual (HH:mm)
    const horaFinal = hora?.trim() || new Date().toTimeString().slice(0, 5);

    if (!esUrgente && !horaFinal) {
      return respuestaEstandar(
        res,
        400,
        false,
        'La hora es obligatoria para turnos programados.'
      );
    }

    const pacienteIdNormalizado = esObjectId
      ? new mongoose.Types.ObjectId(pacienteTextoRaw)
      : null;

    // 1. Regla de penalización por cancelaciones (solo aplica a pacientes registrados en turnos normales)
    if (!esUrgente && pacienteIdNormalizado) {
      const turnosCanceladosCount = await Turno.countDocuments({
        paciente: pacienteIdNormalizado,
        estado: EstadoTurno.CANCELADO,
        activo: false,
      });

      if (turnosCanceladosCount > 3) {
        const ultimoTurnoCancelado = await Turno.findOne({
          paciente: pacienteIdNormalizado,
          estado: EstadoTurno.CANCELADO,
        }).sort({ _id: -1 });

        if (ultimoTurnoCancelado) {
          const fechaCancelacion = new Date(
            ultimoTurnoCancelado._id.getTimestamp() || ultimoTurnoCancelado.fecha
          );
          const diasPenalizacion = 15;
          const fechaFinSancion = new Date(fechaCancelacion);
          fechaFinSancion.setDate(fechaFinSancion.getDate() + diasPenalizacion);

          if (new Date() < fechaFinSancion) {
            const diasRestantes = Math.ceil(
              (fechaFinSancion.getTime() - Date.now()) / (1000 * 60 * 60 * 24)
            );
            return respuestaEstandar(
              res,
              403,
              false,
              `Acción bloqueada: El paciente registra múltiples cancelaciones. No podrá solicitar nuevos turnos por ${diasRestantes} días más.`
            );
          }
        }
      }
    }

    // 2. Validación y normalización de fecha
    const fechaObjTurno = new Date(fecha as string | Date);

    if (isNaN(fechaObjTurno.getTime())) {
      return respuestaEstandar(res, 400, false, 'El formato de la fecha no es válido.');
    }

    const anioT = fechaObjTurno.getUTCFullYear();
    const mesT = String(fechaObjTurno.getUTCMonth() + 1).padStart(2, '0');
    const diaT = String(fechaObjTurno.getUTCDate()).padStart(2, '0');
    const fechaTurnoStr = `${anioT}-${mesT}-${diaT}`;

    const hoyStr = obtenerFechaHoyStr();

    if (fechaTurnoStr < hoyStr) {
      return respuestaEstandar(
        res,
        400,
        false,
        'No se pueden registrar turnos con fechas anteriores al día de hoy.'
      );
    }

    const fechaNormalizada = new Date(`${fechaTurnoStr}T00:00:00.000Z`);

    // 3. Validación de disponibilidad de slot (SOLO para turnos normales; se omite en urgencias)
    if (!esUrgente) {
      const turnoOcupado = await Turno.findOne({
        medico,
        fecha: fechaNormalizada,
        hora: horaFinal,
        estado: { $ne: EstadoTurno.CANCELADO },
        activo: true,
      });

      if (turnoOcupado) {
        return respuestaEstandar(
          res,
          409,
          false,
          'El horario seleccionado ya se encuentra ocupado para este profesional.'
        );
      }
    }

    // 4. Creación del turno únicamente en la colección Turno (nunca crea registro en Paciente)
    const datosDelTurno: Record<string, any> = {
      ...req.body,
      paciente: pacienteIdNormalizado ?? pacienteTextoRaw,
      pacienteTexto: pacienteIdNormalizado ? null : pacienteTextoRaw,
      esUrgencia: esUrgente,
      fecha: fechaNormalizada,
      hora: horaFinal,
      estado: esUrgente ? EstadoTurno.ATENDIDO : EstadoTurno.PENDIENTE,
      observaciones: observaciones || (esUrgente ? 'Ingreso por guardia médica' : ''),
    };

    const nuevoTurno = await Turno.create(datosDelTurno);

    return respuestaEstandar(
      res,
      201,
      true,
      esUrgente ? 'Turno urgente registrado exitosamente' : 'Turno creado exitosamente',
      formatearTurnoConPaciente(nuevoTurno)
    );
  } catch (error: unknown) {
    const err = error as Error & { code?: number; name?: string };
    if (err.code === 11000) {
      return respuestaEstandar(
        res,
        409,
        false,
        'El paciente ya tiene asignado un turno en la misma fecha y hora',
        null
      );
    }
    if (err.name === 'CastError' || err.name === 'ValidationError') {
      return respuestaEstandar(
        res,
        400,
        false,
        'Datos inválidos para registrar el turno. Verificá que el schema de Turno admita texto en paciente o pacienteTexto para urgencias.',
        err.message
      );
    }
    return respuestaEstandar(res, 500, false, 'Error interno del servidor', err.message);
  }
};

const updateTurno = async (
  req: Request<{ id: string }, unknown, IUpdateTurnoDTO>,
  res: Response
) => {
  try {
    const { id } = req.params;
    const datosActualizacion = req.body;

    const turnoExistente = await Turno.findById(id);

    if (!turnoExistente) {
      return respuestaEstandar(res, 404, false, `Turno no encontrado con ID ${id}`);
    }
    if (String(turnoExistente.estado || '').toLowerCase() === EstadoTurno.ATENDIDO) {
      return respuestaEstandar(
        res,
        400,
        false,
        'No se puede modificar este turno porque ya se encuentra en estado ATENDIDO.'
      );
    }

    const pacientePopulate: PopulateOptions = {
      path: 'paciente',
      select: 'nombre apellido obraSocial',
      populate: {
        path: 'obraSocial',
        select: 'razonSocial',
      },
    };

    const turnoActualizado = await Turno.findByIdAndUpdate(id, datosActualizacion, {
      new: true,
      runValidators: true,
    })
      .populate('medico', 'nombre apellido')
      .populate('especialidad', 'nombre');

    if (turnoActualizado) {
      await poblarPacientesSiCorresponde([turnoActualizado], pacientePopulate);
    }

    return respuestaEstandar(
      res,
      200,
      true,
      'Turno actualizado exitosamente',
      turnoActualizado ? formatearTurnoConPaciente(turnoActualizado) : null
    );
  } catch (error: any) {
    if (error.code === 11000) {
      return respuestaEstandar(
        res,
        409,
        false,
        'El médico ya tiene asignado un turno en la misma fecha y hora',
        null
      );
    }

    if (error.name === 'ValidationError') {
      const errores = Object.values(error.errors).map((err: any) => err.message);
      return respuestaEstandar(res, 400, false, 'Error de validación', errores);
    }

    return respuestaEstandar(res, 500, false, 'Error interno del servidor', error.message);
  }
};

const deleteTurno = async (req: Request<{ id: string }>, res: Response) => {
  try {
    const { id } = req.params;

    const turnoBorrado = await Turno.findByIdAndUpdate(
      id,
      { activo: false, estado: EstadoTurno.CANCELADO },
      { new: true }
    );

    if (!turnoBorrado) {
      return respuestaEstandar(res, 404, false, `Turno no encontrado con ID ${id}`);
    }

    return respuestaEstandar(res, 200, true, 'Turno eliminado exitosamente', turnoBorrado);
  } catch (error: any) {
    console.error('Error al eliminar el turno:', error);
    return respuestaEstandar(res, 400, false, 'ID con formato inválido', error.message);
  }
};

const marcarAtendido = async (req: Request<{ id: string }>, res: Response) => {
  try {
    const { id } = req.params;
    const medicoId = obtenerMedicoId(req);
    const turno = await Turno.findById(id);

    if (!turno) {
      return respuestaEstandar(res, 404, false, `Turno no encontrado con ID ${id}`);
    }

    // Un médico solo puede cerrar sus propios turnos.
    if (medicoId && String(turno.medico) !== medicoId) {
      return respuestaEstandar(res, 403, false, 'El turno no pertenece al medico autenticado');
    }

    const estadoActual = String(turno.estado || '').toLowerCase();

    if (estadoActual === EstadoTurno.ATENDIDO || estadoActual === EstadoTurno.FINALIZADO) {
      return respuestaEstandar(res, 400, false, 'Este turno ya se encuentra atendido y no puede modificarse.');
    }

    if (estadoActual === EstadoTurno.CANCELADO) {
      return respuestaEstandar(res, 400, false, 'No se puede atender un turno cancelado.');
    }

    const fechaTurnoStr = new Date(turno.fecha).toISOString().slice(0, 10);
    const hoyStr = obtenerFechaHoyStr();

    // Se permiten turnos de hoy y también vencidos (para poder cerrarlos).
    if (fechaTurnoStr > hoyStr) {
      return respuestaEstandar(
        res,
        400,
        false,
        'Acción no permitida: Solo se pueden atender turnos programados para hoy o fechas anteriores.'
      );
    }

    turno.estado = EstadoTurno.ATENDIDO;
    await turno.save();

    return respuestaEstandar(res, 200, true, 'Turno marcado como atendido exitosamente', {
      ...formatearTurnoConPaciente(turno),
      estado: EstadoTurno.ATENDIDO,
      tieneConsulta: true,
      vencido: false,
    });
  } catch (error: any) {
    return respuestaEstandar(res, 500, false, 'Error de servidor', error.message);
  }
};

const getTurnosPendientesHistoricos = async (req: Request, res: Response) => {
  try {
    const paginacion = obtenerParametrosPaginacion(req.query);
    if (!paginacion) return respuestaEstandar(res, 400, false, errorParametrosPaginacion);

    const hoyStr = obtenerFechaHoyStr();
    const finHoy = new Date(`${hoyStr}T23:59:59.999Z`);
    const filtro = {
      fecha: { $lte: finHoy },
      activo: true,
      estado: {
        $nin: ESTADOS_CERRADOS,
      },
    };

    const pacientePopulate: PopulateOptions = {
      path: 'paciente',
      select: 'nombre apellido obraSocial dni telefono',
      populate: {
        path: 'obraSocial',
        select: 'razonSocial',
      },
    };

    const [turnosRaw, total] = await Promise.all([
      Turno.find(filtro)
        .populate('medico', 'nombre apellido especialidad')
        .populate('especialidad', 'nombre')
        .sort({ fecha: -1, hora: -1 })
        .skip(paginacion.skip)
        .limit(paginacion.limit),
      Turno.countDocuments(filtro),
    ]);

    await poblarPacientesSiCorresponde(turnosRaw, pacientePopulate);
    const turnosHistoricos = turnosRaw.map(formatearTurnoConPaciente);

    return respuestaPaginada(
      res,
      200,
      'Turnos pendientes históricos obtenidos exitosamente',
      turnosHistoricos,
      paginacion.page,
      paginacion.limit,
      total
    );
  } catch (error: unknown) {
    const err = error as Error;
    return respuestaEstandar(res, 500, false, 'Error al obtener los turnos pendientes históricos', err.message);
  }
};

const cancelarTurno = async (req: Request<{ id: string }>, res: Response) => {
  try {
    const { id } = req.params;

    const turno = await Turno.findById(id);

    if (!turno) {
      return respuestaEstandar(res, 404, false, `Turno no encontrado con ID ${id}`);
    }

    const estadoActual = String(turno.estado || '').toLowerCase();

    if (estadoActual === EstadoTurno.ATENDIDO || estadoActual === EstadoTurno.FINALIZADO) {
      return respuestaEstandar(res, 400, false, 'No se puede cancelar un turno que ya ha sido atendido.');
    }

    if (estadoActual === EstadoTurno.CANCELADO) {
      return respuestaEstandar(res, 400, false, 'Este turno ya se encuentra cancelado.');
    }

    turno.estado = EstadoTurno.CANCELADO;
    turno.activo = false;
    await turno.save();

    return respuestaEstandar(res, 200, true, 'Turno cancelado exitosamente', turno);
  } catch (error: unknown) {
    const err = error as Error;
    return respuestaEstandar(res, 500, false, 'Error al cancelar el turno', err.message);
  }
};

const getMisTurnos = async (
  req: Request<unknown, unknown, unknown, { historial?: string; page?: string; limit?: string }>,
  res: Response
) => {
  try {
    const paginacion = obtenerParametrosPaginacion(req.query);
    if (!paginacion) return respuestaEstandar(res, 400, false, errorParametrosPaginacion);

    const usuario = (req as unknown as RequestAutenticado).usuario;

    if (!usuario?.email) {
      return respuestaEstandar(res, 401, false, 'No autorizado');
    }

    const paciente = await Paciente.findOne({ email: usuario.email.toLowerCase() });

    if (!paciente) {
      return respuestaEstandar(res, 404, false, 'No se encontró la ficha de paciente asociada a tu usuario');
    }

    const filtro: Record<string, unknown> = { paciente: paciente._id, activo: true };

    if (req.query.historial !== 'true') {
      const limite = new Date();
      limite.setDate(limite.getDate() - 30);
      limite.setHours(0, 0, 0, 0);
      filtro.fecha = { $gte: limite };
    }

    const [turnos, total] = await Promise.all([
      Turno.find(filtro)
        .populate('medico', 'nombre apellido')
        .populate('especialidad', 'nombre')
        .sort({ fecha: 1, hora: 1 })
        .skip(paginacion.skip)
        .limit(paginacion.limit),
      Turno.countDocuments(filtro),
    ]);

    return respuestaPaginada(
      res,
      200,
      'Turnos obtenidos exitosamente',
      turnos,
      paginacion.page,
      paginacion.limit,
      total
    );
  } catch (error: any) {
    return respuestaEstandar(res, 500, false, 'Error al obtener los turnos', error.message);
  }
};

const getMiTurnoById = async (req: Request<{ id: string }>, res: Response) => {
  try {
    const usuario = (req as unknown as RequestAutenticado).usuario;

    if (!usuario?.email) {
      return respuestaEstandar(res, 401, false, 'No autorizado');
    }

    const paciente = await Paciente.findOne({ email: usuario.email.toLowerCase() });

    if (!paciente) {
      return respuestaEstandar(res, 404, false, 'No se encontró la ficha de paciente asociada a tu usuario');
    }

    const turno = await Turno.findOne({ _id: req.params.id, paciente: paciente._id })
      .populate('medico', 'nombre apellido')
      .populate('especialidad', 'nombre');

    if (!turno) {
      return respuestaEstandar(res, 404, false, 'Turno no encontrado');
    }

    const consulta = await ConsultaMedica.findOne({
      turno: turno._id,
      paciente: paciente._id,
      activo: true,
    })
      .populate('medico', 'nombre apellido')
      .select('motivo diagnostico tratamiento observaciones estado fecha medico');

    return respuestaEstandar(res, 200, true, 'Turno obtenido exitosamente', {
      turno,
      consulta: consulta || null,
    });
  } catch (error: any) {
    return respuestaEstandar(res, 400, false, 'Error al obtener el turno', error.message);
  }
};

export {
  getTurnos,
  getTurnoById,
  getTurnosDisponibles,
  getDisponibilidadMes,
  createTurno,
  updateTurno,
  deleteTurno,
  marcarAtendido,
  getTurnosPendientesHistoricos,
  cancelarTurno,
  getMisTurnos,
  getMiTurnoById,
};
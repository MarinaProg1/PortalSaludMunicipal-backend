import type { Request, Response } from "express";
import mongoose from "mongoose";
import HistorialMedico from "./historialMedico.models";
import { respuestaEstandar } from "../../utils/respuestaEstandar";
import {
  obtenerMedicoId,
  idsPacientesDelMedico,
  pacientePerteneceAlMedico,
} from "../../utils/medicoScope";
import {
  errorParametrosPaginacion,
  obtenerParametrosPaginacion,
  respuestaPaginada,
} from "../../utils/paginacion";

type RequestConUsuario = Request & {
  rol?: string;
  usuario?: { id?: string; _id?: string; email?: string; rol?: string };
  user?: { id?: string; _id?: string; email?: string; rol?: string };
};

const obtenerRolRequest = (req: Request): string => {
  const r = req as RequestConUsuario;
  return String(r.rol || r.usuario?.rol || r.user?.rol || "")
    .trim()
    .toUpperCase();
};

const obtenerEmailRequest = (req: Request): string => {
  const r = req as RequestConUsuario;
  return String(r.usuario?.email || r.user?.email || "")
    .trim()
    .toLowerCase();
};

// Resuelve el ID de la ficha de Paciente cuando el usuario autenticado es PACIENTE.
const resolverPacienteAutenticadoId = async (req: Request): Promise<string | null> => {
  const email = obtenerEmailRequest(req);
  if (!email) return null;

  const modeloPaciente = mongoose.models.Paciente;
  const paciente = modeloPaciente
    ? await modeloPaciente.collection.findOne<{ _id: unknown }>(
        { email },
        { projection: { _id: 1 } }
      )
    : await mongoose.connection.collection("pacientes").findOne<{ _id: unknown }>(
        { email },
        { projection: { _id: 1 } }
      );

  return paciente?._id ? String(paciente._id) : null;
};

const descripcionesNormalizadas = (items: unknown): string[] =>
  (Array.isArray(items) ? items : [])
    .map((item: any) => (typeof item === "string" ? item : item?.descripcion || ""))
    .map((descripcion: string) => descripcion.trim().toLowerCase())
    .filter(Boolean);

// Valida permisos de lectura/escritura sobre un historial según rol (PACIENTE, MEDICO o personal).
const buscarHistorialAutorizado = async (
  req: Request,
  id: string,
  soloLectura = false
) => {
  const historial = await HistorialMedico.findById(id);

  if (!historial) {
    return { historial: null, existe: false, autorizado: false };
  }

  const rol = obtenerRolRequest(req);

  if (rol === "PACIENTE") {
    if (!soloLectura) {
      return { historial, existe: true, autorizado: false };
    }
    const pacienteId = await resolverPacienteAutenticadoId(req);
    if (!pacienteId || String(historial.paciente) !== pacienteId) {
      return { historial, existe: true, autorizado: false };
    }
    return { historial, existe: true, autorizado: true };
  }

  const medicoId = obtenerMedicoId(req);

  if (medicoId && !(await pacientePerteneceAlMedico(medicoId, String(historial.paciente)))) {
    return { historial, existe: true, autorizado: false };
  }

  return { historial, existe: true, autorizado: true };
};

const getHistorialMedico = async (req: Request, res: Response) => {
  try {
    const paginacion = obtenerParametrosPaginacion(req.query);
    if (!paginacion) return respuestaEstandar(res, 400, false, errorParametrosPaginacion);

    const { paciente } = req.query as { paciente?: string };
    const rol = obtenerRolRequest(req);
    const filtro: Record<string, unknown> = { activo: true };

    if (rol === "PACIENTE") {
      const pacienteId = await resolverPacienteAutenticadoId(req);
      if (!pacienteId) {
        return respuestaPaginada(
          res,
          200,
          "Historiales obtenidos",
          [],
          paginacion.page,
          paginacion.limit,
          0
        );
      }
      if (paciente && String(paciente) !== pacienteId) {
        return respuestaPaginada(
          res,
          200,
          "Historiales obtenidos",
          [],
          paginacion.page,
          paginacion.limit,
          0
        );
      }
      filtro.paciente = pacienteId;
    } else {
      const medicoId = obtenerMedicoId(req);

      if (medicoId) {
        const ids = await idsPacientesDelMedico(medicoId);

        if (paciente) {
          const permitido = ids.some((id) => String(id) === String(paciente));
          if (!permitido) {
            return respuestaPaginada(
              res,
              200,
              "Historiales obtenidos",
              [],
              paginacion.page,
              paginacion.limit,
              0
            );
          }
          filtro.paciente = paciente;
        } else {
          filtro.paciente = { $in: ids };
        }
      } else if (paciente) {
        filtro.paciente = paciente;
      }
    }

    const [historiales, total] = await Promise.all([
      HistorialMedico.find(filtro)
        .sort({ updatedAt: -1 })
        .populate("paciente", "nombre apellido dni")
        .populate("ultimaActualizacionPor", "nombre apellido")
        .skip(paginacion.skip)
        .limit(paginacion.limit),
      HistorialMedico.countDocuments(filtro),
    ]);

    return respuestaPaginada(
      res,
      200,
      "Historiales obtenidos",
      historiales,
      paginacion.page,
      paginacion.limit,
      total
    );
  } catch (error: any) {
    return respuestaEstandar(res, 500, false, "Error al obtener historiales", error.message);
  }
};

const getHistorialByPaciente = async (
  req: Request<{ pacienteId: string }>,
  res: Response
) => {
  try {
    const rol = obtenerRolRequest(req);

    if (rol === "PACIENTE") {
      const pacienteId = await resolverPacienteAutenticadoId(req);
      if (!pacienteId || String(req.params.pacienteId) !== pacienteId) {
        return respuestaEstandar(
          res,
          403,
          false,
          "No tenés acceso al historial de este paciente"
        );
      }
    } else {
      const medicoId = obtenerMedicoId(req);

      if (
        medicoId &&
        !(await pacientePerteneceAlMedico(medicoId, req.params.pacienteId))
      ) {
        return respuestaEstandar(
          res,
          403,
          false,
          "No tenés acceso al historial de este paciente"
        );
      }
    }

    const historial = await HistorialMedico.findOne({
      paciente: req.params.pacienteId,
      activo: true,
    })
      .populate("paciente")
      .populate("ultimaActualizacionPor", "nombre apellido");

    if (!historial) {
      return respuestaEstandar(
        res,
        404,
        false,
        "Este paciente aún no tiene historial médico"
      );
    }

    return respuestaEstandar(res, 200, true, "Historial encontrado", historial);
  } catch (error: any) {
    return respuestaEstandar(res, 500, false, "Error al buscar historial", error.message);
  }
};

const getHistorialById = async (req: Request<{ id: string }>, res: Response) => {
  try {
    const { id } = req.params;
    const { historial, existe, autorizado } = await buscarHistorialAutorizado(
      req,
      id,
      true
    );

    if (!existe || !historial) {
      return respuestaEstandar(res, 404, false, "Historial no encontrado");
    }
    if (!autorizado) {
      return respuestaEstandar(
        res,
        403,
        false,
        "No tenés acceso al historial de este paciente"
      );
    }

    const poblado = await HistorialMedico.findById(historial._id)
      .populate("paciente", "nombre apellido dni email telefono obraSocial")
      .populate("ultimaActualizacionPor", "nombre apellido");

    return respuestaEstandar(res, 200, true, "Historial encontrado", poblado);
  } catch (error: any) {
    return respuestaEstandar(res, 500, false, "Error al buscar historial", error.message);
  }
};

const createHistorialMedico = async (req: Request, res: Response) => {
  try {
    const medicoId = obtenerMedicoId(req);

    if (medicoId) {
      if (!(await pacientePerteneceAlMedico(medicoId, String(req.body.paciente)))) {
        return respuestaEstandar(
          res,
          403,
          false,
          "El paciente no pertenece a los pacientes del médico"
        );
      }
      req.body.ultimaActualizacionPor = medicoId;
    }

    const existe = await HistorialMedico.findOne({ paciente: req.body.paciente });
    if (existe) {
      return respuestaEstandar(
        res,
        409,
        false,
        "El paciente ya posee un historial médico. Use PUT para actualizarlo"
      );
    }

    const nuevo = await HistorialMedico.create(req.body);
    return respuestaEstandar(res, 201, true, "Historial médico creado", nuevo);
  } catch (error: any) {
    return respuestaEstandar(res, 500, false, "Error al crear historial", error.message);
  }
};

const updateHistorialMedico = async (req: Request<{ id: string }>, res: Response) => {
  try {
    const { historial, existe, autorizado } = await buscarHistorialAutorizado(
      req,
      req.params.id,
      false
    );

    if (!existe || !historial) {
      return respuestaEstandar(res, 404, false, "Historial no encontrado");
    }
    if (!autorizado) {
      return respuestaEstandar(
        res,
        403,
        false,
        "No tenés acceso al historial de este paciente"
      );
    }

    const updateData: Record<string, unknown> = { ...req.body };
    const medicoId = obtenerMedicoId(req);
    if (medicoId) updateData.ultimaActualizacionPor = medicoId;

    const actualizado = await HistorialMedico.findByIdAndUpdate(
      req.params.id,
      updateData,
      { new: true, runValidators: true }
    );

    if (!actualizado) return respuestaEstandar(res, 404, false, "Historial no encontrado");

    return respuestaEstandar(
      res,
      200,
      true,
      "Historial actualizado correctamente",
      actualizado
    );
  } catch (error: any) {
    return respuestaEstandar(res, 400, false, "Error al actualizar", error.message);
  }
};

const agregarElemento = async (
  req: Request<{ id: string }>,
  res: Response,
  campo: "alergias" | "medicacionActual" | "enfermedadesCronicas",
  mensajeDuplicado: string,
  mensajeOk: string,
  mensajeError: string
) => {
  try {
    const { historial, existe, autorizado } = await buscarHistorialAutorizado(
      req,
      req.params.id,
      false
    );

    if (!existe || !historial) {
      return respuestaEstandar(res, 404, false, "Historial médico no encontrado");
    }
    if (!autorizado) {
      return respuestaEstandar(
        res,
        403,
        false,
        "No tenés acceso al historial de este paciente"
      );
    }

    const descripcion = String(req.body.descripcion || "").trim();

    if (!descripcion) {
      return respuestaEstandar(res, 400, false, "La descripción es obligatoria");
    }

    if (
      descripcionesNormalizadas(historial[campo]).includes(descripcion.toLowerCase())
    ) {
      return respuestaEstandar(res, 400, false, mensajeDuplicado);
    }

    const update: Record<string, any> = {
      $push: {
        [campo]: { descripcion, fechaDeCreacion: new Date() },
      },
    };

    const medicoId = obtenerMedicoId(req);
    if (medicoId) update.$set = { ultimaActualizacionPor: medicoId };

    const historialActualizado = await HistorialMedico.findByIdAndUpdate(
      req.params.id,
      update,
      { returnDocument: "after", runValidators: true, context: "query" }
    );

    if (!historialActualizado) {
      return respuestaEstandar(res, 404, false, "Historial médico no encontrado");
    }

    return respuestaEstandar(res, 200, true, mensajeOk, historialActualizado);
  } catch (error: any) {
    return respuestaEstandar(res, 400, false, mensajeError, error.message);
  }
};

const agregarAlergia = async (req: Request<{ id: string }>, res: Response) =>
  agregarElemento(
    req,
    res,
    "alergias",
    "Esta alergia ya se encuentra registrada en el historial del paciente",
    "Alergia agregada correctamente",
    "Error al agregar alergia"
  );

const agregarMedicacion = async (req: Request<{ id: string }>, res: Response) =>
  agregarElemento(
    req,
    res,
    "medicacionActual",
    "Este medicamento ya figura en la medicación actual del paciente",
    "Medicamento agregado correctamente",
    "Error al agregar el medicamento"
  );

const agregarEnfermedadCronica = async (
  req: Request<{ id: string }>,
  res: Response
) =>
  agregarElemento(
    req,
    res,
    "enfermedadesCronicas",
    "Esta enfermedad ya figura en la historia médica del paciente",
    "La enfermedad se agregó correctamente",
    "Error al agregar la nueva enfermedad crónica"
  );

const deleteHistorialMedico = async (req: Request<{ id: string }>, res: Response) => {
  try {
    const { existe, autorizado } = await buscarHistorialAutorizado(
      req,
      req.params.id,
      false
    );

    if (!existe) return respuestaEstandar(res, 404, false, "Historial no encontrado");
    if (!autorizado) {
      return respuestaEstandar(
        res,
        403,
        false,
        "No tenés acceso al historial de este paciente"
      );
    }

    const borrado = await HistorialMedico.findByIdAndUpdate(
      req.params.id,
      { activo: false },
      { new: true }
    );
    if (!borrado) return respuestaEstandar(res, 404, false, "Historial no encontrado");
    return respuestaEstandar(
      res,
      200,
      true,
      "Historial archivado (baja lógica)",
      borrado
    );
  } catch (error: any) {
    return respuestaEstandar(res, 400, false, "Error al archivar", error.message);
  }
};

export {
  getHistorialMedico,
  getHistorialByPaciente,
  getHistorialById,
  createHistorialMedico,
  updateHistorialMedico,
  agregarMedicacion,
  agregarAlergia,
  deleteHistorialMedico,
  agregarEnfermedadCronica,
};
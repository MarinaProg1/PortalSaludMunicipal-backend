import type { Request, Response } from "express";
import { HorarioAtencion } from "./horarioAtencion.models";
import type { IHorarioAtencionDTO } from "./dtos/horarioAtencion.schema";
import { respuestaEstandar } from "../../utils/respuestaEstandar";
import { DiasSemana } from "./enum/diasSemana.enum";
import { errorParametrosPaginacion, obtenerParametrosPaginacion, respuestaPaginada } from "../../utils/paginacion";

const getHorarioAtencion = async (req: Request, res: Response) => {
  try {
    const paginacion = obtenerParametrosPaginacion(req.query);
    if (!paginacion) return respuestaEstandar(res, 400, false, errorParametrosPaginacion);

    const { medico, diaSemana } = req.query as { medico?: string; diaSemana?: string };
    const filtro: Record<string, string> = {};
    const medicoId = (req as any).medicoId as string | undefined;

    if (medicoId) {
      filtro.medico = medicoId;
    } else if (medico) {
      filtro.medico = medico;
    }
    if (diaSemana) filtro.diaSemana = diaSemana;

    const [horario, total] = await Promise.all([
      HorarioAtencion.find(filtro)
        .populate("medico", "nombre apellido")
        .skip(paginacion.skip)
        .limit(paginacion.limit),
      HorarioAtencion.countDocuments(filtro),
    ]);

    return respuestaPaginada(
      res,
      200,
      "Horario de atención obtenido correctamente",
      horario,
      paginacion.page,
      paginacion.limit,
      total
    );
  } catch (error: any) {
    return respuestaEstandar(res, 500, false, "Error al obtener el horario de atención", error.message);
  }
};

const createHorarioAtencion = async (req: Request<unknown, unknown, IHorarioAtencionDTO>, res: Response) => {
  try {
    const nuevoHorario = await HorarioAtencion.create(req.body);

    return respuestaEstandar(res, 201, true, "Horario de atención creado correctamente", nuevoHorario);
  } catch (error: any) {
    return respuestaEstandar(res, 500, false, "Error al crear el horario de atención", error.message);
  }
};

const updateHorarioAtencion = async (req: Request<unknown, unknown, IHorarioAtencionDTO>, res: Response) => {
  try {
    const { id } = req.params as { id: string };
    const horarioActualizado = await HorarioAtencion.findByIdAndUpdate(id, req.body, { new: true });

    if (!horarioActualizado) {
      return respuestaEstandar(res, 404, false, "Horario de atención no encontrado", null);
    }

    return respuestaEstandar(res, 200, true, "Horario de atención actualizado correctamente", horarioActualizado);
  } catch (error: any) {
    return respuestaEstandar(res, 500, false, "Error al actualizar el horario de atención", error.message);
    console.log(error.id);
  }
};

const deleteHorarioAtencion = async (req: Request<{ id: string }>, res: Response) => {
  try {
    const horarioBorrado = await HorarioAtencion.findByIdAndDelete(req.params.id);

    if (!horarioBorrado) {
      return respuestaEstandar(res, 404, false, "Horario de atención no encontrado");
    }

    return respuestaEstandar(res, 200, true, "Horario de atención eliminado correctamente", horarioBorrado);
  } catch (error: any) {
    return respuestaEstandar(res, 400, false, "Error al eliminar el horario de atención", error.message);
  }
};

export { getHorarioAtencion, createHorarioAtencion, updateHorarioAtencion, deleteHorarioAtencion };
import type { Response } from 'express';

export interface ParametrosPaginacion {
  page: number;
  limit: number;
  skip: number;
}

const parsearEnteroPositivo = (valor: unknown): number | undefined => {
  if (typeof valor !== 'string' || !/^[1-9]\d*$/.test(valor)) {
    return undefined;
  }

  const numero = Number(valor);
  return Number.isSafeInteger(numero) ? numero : undefined;
};

export const obtenerParametrosPaginacion = (
  query: object
): ParametrosPaginacion | undefined => {
  const pageQuery = 'page' in query ? query.page : undefined;
  const limitQuery = 'limit' in query ? query.limit : undefined;
  const page = pageQuery === undefined ? 1 : parsearEnteroPositivo(pageQuery);
  const limit = limitQuery === undefined ? 10 : parsearEnteroPositivo(limitQuery);

  if (page === undefined || limit === undefined || limit > 100) {
    return undefined;
  }

  const skip = (page - 1) * limit;
  if (!Number.isSafeInteger(skip)) {
    return undefined;
  }

  return { page, limit, skip };
};

export const respuestaPaginada = <T>(
  res: Response,
  statusCode: number,
  message: string,
  data: T,
  page: number,
  limit: number,
  total: number
): Response => {
  const totalPages = Math.ceil(total / limit);

  return res.status(statusCode).json({
    ok: true,
    message,
    data,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page < totalPages,
      hasPreviousPage: page > 1,
    },
  });
};

export const errorParametrosPaginacion =
  'Los parámetros page y limit deben ser enteros positivos; limit no puede superar 100';

INSERT INTO cost_method (code, mode, name, formula, unit, assumptions, limitations)
VALUES ('RIDE_HAIL_CORRIDOR', 'RIDE_HAIL', 'Simulação histórica do corredor', 'Preço médio da categoria × distância da consulta / distância média do corredor, arredondado em reais', 'BRL', 'Taboão da Serra para São Paulo, em percursos próximos da distância de referência.', 'Sem ajuste de demanda, tempo ou garantia de preço. Aplicável apenas a rotas sem pedágio identificado.')
ON CONFLICT (code) DO NOTHING;

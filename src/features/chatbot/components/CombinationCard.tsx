import {
  Disc,
  RulerDimensionLine,
  Weight,
  Gauge,
  RefreshCw,
  ArrowUpRight,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Product, TyreCombination } from "../types";
import { WetGripIcon } from "./WetGripIcon";
import { RollingNoiseIcon } from "./RollingNoiseIcon";

function AxleSection({
  title,
  tyres,
  isPremiumCombo,
}: {
  title: string;
  tyres: Product[];
  isPremiumCombo?: boolean;
}) {
  const { t } = useTranslation();

  if (!tyres.length) return null;

  return (
    <section className="rk-combination-axle">
      <h4 className="rk-combination-axle-title">{title}</h4>

      {tyres.map((tyre, index) => {
        const imageUrl = tyre.image_url || tyre.image;

        return (
          <div
            className="rk-combination-tyre"
            key={tyre.tyre_id || `${tyre.model}-${index}`}
          >
            {(tyre.is_premium || isPremiumCombo) && (
              <span className="rk-combination-premium-badge">⭐ PREMIUM</span>
            )}

            <div className="rk-combination-tyre-main">
              <div className="rk-combination-tyre-details">
                <div className="rk-combination-title">
                  {tyre.brand && (
                    <span className="rk-combination-tyre-brand">
                      {tyre.brand}
                    </span>
                  )}
                  <strong className="rk-combination-brand">
                    {tyre.model || tyre.name || "Tyre"}
                  </strong>
                </div>

                {tyre.size && (
                  <strong className="rk-combination-size">
                    <RulerDimensionLine />
                    {tyre.size}
                  </strong>
                )}

                <div className="rk-combination-specs">
                  {tyre.load_index != null && (
                    <span>
                      <Weight />
                      Load: <strong>{tyre.load_index}</strong>
                    </span>
                  )}

                  {tyre.speed_rating && (
                    <span>
                      <Gauge />
                      Speed: <strong>{tyre.speed_rating}</strong>
                    </span>
                  )}
                </div>

                {tyre.eu_label && (
                  <div className="rk-combination-eu-label">
                    <strong className="rk-combination-eu-title">
                      EU Tyre Label
                    </strong>

                    <div className="rk-combination-eu-values">
                      {tyre.eu_label.wet_grip != null && (
                        <span title="Wet grip">
                          <WetGripIcon
                            className="rk-combination-eu-icon"
                            role="img"
                            aria-hidden={undefined}
                            aria-label="Wet grip"
                          />
                          <strong>{tyre.eu_label.wet_grip}</strong>
                        </span>
                      )}

                      {tyre.eu_label.rolling_resistance != null && (
                        <span title="Rolling resistance">
                          <RefreshCw />
                          <strong>{tyre.eu_label.rolling_resistance}</strong>
                        </span>
                      )}

                      {tyre.eu_label.noise_db != null && (
                        <span title="Rolling noise">
                          <RollingNoiseIcon
                            className="rk-combination-eu-icon"
                            role="img"
                            aria-hidden={undefined}
                            aria-label="Rolling noise"
                          />
                          <strong>{tyre.eu_label.noise_db} dB</strong>
                        </span>
                      )}
                    </div>
                  </div>
                )}

                <div className="rk-combination-price-row">
                  {typeof tyre.price === "number" && (
                    <strong className="rk-combination-price">
                      {new Intl.NumberFormat("en-IE", {
                        style: "currency",
                        currency: "EUR",
                      }).format(tyre.price)}
                    </strong>
                  )}

                  {tyre.availability === false ? (
                    <span className="rk-combination-stock-badge rk-combination-outstock">
                      <i className="rk-combination-stock-dot" />
                      {t("out_of_stock")}
                    </span>
                  ) : (
                    typeof tyre.in_stock === "number" && (
                      <span className="rk-combination-stock-badge rk-combination-stock-count">
                        <i className="rk-combination-stock-dot" />
                        {t("Stock")}: {tyre.in_stock}
                      </span>
                    )
                  )}
                </div>
              </div>

              <div className="rk-combination-tyre-media">
                {imageUrl ? (
                  <img
                    className="rk-combination-tyre-image"
                    src={imageUrl}
                    alt={tyre.model || tyre.name || "Tyre"}
                    loading="lazy"
                  />
                ) : (
                  <div
                    className="rk-combination-tyre-image rk-combination-image-placeholder"
                    aria-hidden="true"
                  >
                    <Disc />
                  </div>
                )}
              </div>
            </div>

            {tyre.buy_link && (
              <a
                href={tyre.buy_link}
                target="_blank"
                rel="noopener noreferrer"
                className="rk-combination-buy"
              >
                {t("view_and_buy")}
                <ArrowUpRight />
              </a>
            )}
          </div>
        );
      })}
    </section>
  );
}

export function CombinationCard({
  combination,
}: {
  combination: TyreCombination;
}) {
  const { t } = useTranslation();

  return (
    <article className="rk-combination-card">
      {/* <header className="rk-combination-header">
        <span>{combination.brand}</span>
        <h3>{combination.model}</h3>
      </header> */}

      <AxleSection
        title={t("Front Axle")}
        tyres={combination.front_tyres || []}
        isPremiumCombo={combination.is_premium}
      />

      <AxleSection
        title={t("Rear Axle")}
        tyres={combination.rear_tyres || []}
        isPremiumCombo={combination.is_premium}
      />
    </article>
  );
}

import { useCallback, useEffect, useState } from "react";
import useEmblaCarousel from "embla-carousel-react";
import type { EmblaCarouselType } from "embla-carousel";
import { CombinationCard } from "./CombinationCard";
import type { TyreCombination } from "../types";

export function CombinationCarousel({
  combinations,
}: {
  combinations: TyreCombination[];
}) {
  const [emblaRef, emblaApi] = useEmblaCarousel({
    align: "start",
    loop: false,
  });

  const [prevDisabled, setPrevDisabled] = useState(true);
  const [nextDisabled, setNextDisabled] = useState(true);
  const [selected, setSelected] = useState(0);
  const [snapCount, setSnapCount] = useState(0);

  const onSelect = useCallback((api: EmblaCarouselType) => {
    setPrevDisabled(!api.canScrollPrev());
    setNextDisabled(!api.canScrollNext());
    setSelected(api.selectedScrollSnap());
    setSnapCount(api.scrollSnapList().length);
  }, []);

  useEffect(() => {
    if (!emblaApi) return;

    onSelect(emblaApi);
    emblaApi.on("select", onSelect).on("reInit", onSelect);

    return () => {
      emblaApi.off("select", onSelect);
      emblaApi.off("reInit", onSelect);
    };
  }, [emblaApi, onSelect]);

  if (!combinations?.length) return null;

  return (
    <div className="rk-combination-carousel">
      <div className="rk-combination-viewport" ref={emblaRef}>
        <div className="rk-combination-container">
          {combinations.map((combination, index) => (
            <div className="rk-combination-slide" key={index}>
              <CombinationCard combination={combination} />
            </div>
          ))}
        </div>
      </div>

      <div className="rk-combination-controls">
        <div className="rk-combination-buttons">
          <button
            type="button"
            onClick={() => emblaApi?.scrollPrev()}
            disabled={prevDisabled}
            aria-label="Previous combination"
          >
            ‹
          </button>

          <button
            type="button"
            onClick={() => emblaApi?.scrollNext()}
            disabled={nextDisabled}
            aria-label="Next combination"
          >
            ›
          </button>
        </div>

        {snapCount > 1 && (
          <span>
            {selected + 1} / {snapCount}
          </span>
        )}
      </div>
    </div>
  );
}

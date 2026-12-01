# Parts model: test report

Trained 2026-12-01 by `scripts/parts/train.ts` on 2873 catalog listings (8360 photos) from Amazon Berkeley Objects; 337 listings picked the best epoch (6 of 40). Scored on 783 listings of products it never saw (every colour and size variant of a product is on the same side of the split). Labels come from each listing's own words, so they are noisy: a listing that never mentions its legs has no leg answer and is not scored on it.

Each listing is scored once, with the probabilities of its photos (up to three) averaged, as the app does with several photos. "First photo" uses only the main catalog photo.

| Question | Listings | Most common answer | Zero-shot SigLIP | **Parts model** | Zero-shot, first photo | Parts model, first photo |
| --- | --- | --- | --- | --- | --- | --- |
| kind | 783 | 12.1% | 81.0% | **83.5%** | 80.3% | 83.9% |
| support | 462 | 73.8% | 46.1% | **91.1%** | 49.4% | 90.0% |
| legStyle | 85 | 60.0% | 36.5% | **83.5%** | 41.2% | 90.6% |
| top | 111 | 66.7% | 91.9% | **91.9%** | 93.7% | 92.8% |
| drawers | 771 | 88.2% | 90.4% | **91.3%** | 88.2% | 91.3% |
| doors | 770 | 95.5% | 87.7% | **94.9%** | 86.2% | 95.1% |
| shelves | 707 | 93.5% | 86.0% | **91.7%** | 86.7% | 91.8% |
| arms | 362 | 57.2% | 59.1% | **88.1%** | 61.0% | 86.7% |
| back | 399 | 68.4% | 66.4% | **91.2%** | 61.9% | 92.2% |
| stretchers | 104 | 75.0% | 85.6% | **81.7%** | 82.7% | 80.8% |
| lowerShelf | 204 | 95.1% | 59.3% | **94.6%** | 60.8% | 94.1% |
| casters | 783 | 94.9% | 94.3% | **97.4%** | 96.0% | 97.4% |
| upholstered | 406 | 87.7% | 77.6% | **94.8%** | 79.1% | 93.6% |
| metalBase | 379 | 73.1% | 84.7% | **96.0%** | 85.0% | 97.1% |
| mean over questions | | 74.4% | 74.7% | **90.9%** | 75.2% | 91.3% |

Kind, top 3: zero-shot 93.5%, parts model 95.7%. Counts within one (drawers, doors, shelves): drawers 96.0%, doors 96.2%, shelves 95.5%.

On the 380 test listings of the ten kinds GrainForge knew before (now one of 24 to choose from): zero-shot 79.7%, parts model 80.3%.

## Balanced accuracy

Most answers are lopsided (most furniture has no drawers), so plain accuracy flatters always giving the common answer. Balanced accuracy is the mean of the hit rates for each answer.

| Question | Most common answer | Zero-shot SigLIP | **Parts model** |
| --- | --- | --- | --- |
| kind | 4.8% | 77.8% | **80.3%** |
| support | 25.0% | 45.2% | **77.5%** |
| legStyle | 20.0% | 46.2% | **82.4%** |
| top | 50.0% | 90.5% | **90.5%** |
| drawers | 14.3% | 56.1% | **48.0%** |
| doors | 25.0% | 50.7% | **60.7%** |
| shelves | 14.3% | 41.7% | **49.2%** |
| arms | 50.0% | 53.4% | **88.2%** |
| back | 50.0% | 73.5% | **91.0%** |
| stretchers | 50.0% | 78.8% | **78.8%** |
| lowerShelf | 50.0% | 78.6% | **92.4%** |
| casters | 50.0% | 73.3% | **84.5%** |
| upholstered | 50.0% | 84.6% | **89.3%** |
| metalBase | 50.0% | 84.9% | **95.4%** |
| mean over questions | 36.0% | 66.8% | **79.2%** |

## Kind, per kind

| Kind | Test listings | Zero-shot | Parts model |
| --- | --- | --- | --- |
| table | 95 | 91.6% | 88.4% |
| desk | 39 | 64.1% | 89.7% |
| bench | 22 | 77.3% | 50.0% |
| stool | 63 | 92.1% | 95.2% |
| chair | 87 | 55.2% | 67.8% |
| armchair | 68 | 94.1% | 91.2% |
| sofa | 101 | 92.1% | 91.1% |
| ottoman | 79 | 83.5% | 89.9% |
| bookcase | 22 | 68.2% | 77.3% |
| wall-shelf | 8 | 75.0% | 75.0% |
| shoe-rack | 10 | 70.0% | 80.0% |
| cabinet | 24 | 70.8% | 50.0% |
| dresser | 23 | 91.3% | 87.0% |
| nightstand | 20 | 75.0% | 70.0% |
| tv-stand | 25 | 56.0% | 68.0% |
| wardrobe | 11 | 45.5% | 81.8% |
| cart | 10 | 90.0% | 90.0% |
| chest | 0 | – | – |
| bed | 40 | 87.5% | 90.0% |
| headboard | 9 | 66.7% | 66.7% |
| frame | 19 | 100.0% | 100.0% |
| rack | 8 | 87.5% | 87.5% |
| planter | 0 | – | – |
| utensil | 0 | – | – |

Weights: `public/models/parts-model.json`, 0.37 MB (8-bit). Data: Collins et al., "ABO: Dataset and Benchmarks for Real-World 3D Object Understanding", CVPR 2022. Amazon.com, Inc. CC BY 4.0, https://creativecommons.org/licenses/by/4.0/.

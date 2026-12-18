#include "Game/SLLHud.h"
#include "Game/LLGameMode.h"
#include "Styling/CoreStyle.h"
#include "Widgets/Images/SImage.h"
#include "Widgets/Layout/SBorder.h"
#include "Widgets/Layout/SBox.h"
#include "Widgets/SBoxPanel.h"
#include "Widgets/SOverlay.h"
#include "Widgets/Text/STextBlock.h"

using FRead = FString (ALLGameMode::*)() const;

static FSlateFontInfo Korean(int32 Size, bool bBold = false)
{
	// Windows 에 들어 있는 맑은 고딕. 글꼴 파일을 배포하지 않는다.
	return FSlateFontInfo(FString(bBold ? TEXT("C:/Windows/Fonts/malgunbd.ttf") : TEXT("C:/Windows/Fonts/malgun.ttf")), Size);
}

void SLLHud::Construct(const FArguments& A)
{
	const TWeakObjectPtr<ALLGameMode> G = A._Game;
	const FSlateBrush* White = FCoreStyle::Get().GetBrush("GenericWhiteBox");
	const FLinearColor Ink(.92f, .84f, .69f), Back(.006f, .010f, .014f, .82f), Amber(.91f, .57f, .20f);

	auto Panel = [&](FRead Fn, int32 Size, FLinearColor Color, float Wrap, ETextJustify::Type J) -> TSharedRef<SWidget>
	{
		return SNew(SBorder).BorderImage(White).BorderBackgroundColor(Back).Padding(FMargin(22, 13))
			.Visibility_Lambda([G, Fn] { return G.IsValid() && !(G.Get()->*Fn)().IsEmpty() ? EVisibility::HitTestInvisible : EVisibility::Collapsed; })
			[
				SNew(STextBlock).Font(Korean(Size)).ColorAndOpacity(Color).WrapTextAt(Wrap).Justification(J).LineHeightPercentage(1.2f)
				.Text_Lambda([G, Fn] { return FText::FromString(G.IsValid() ? (G.Get()->*Fn)() : FString()); })
			];
	};

	ChildSlot
	[
		SNew(SOverlay)
		+ SOverlay::Slot()
		[
			SNew(SImage).Image(White).Visibility(EVisibility::HitTestInvisible)
			.ColorAndOpacity_Lambda([G] { return FSlateColor(FLinearColor(.0015f, .002f, .003f, G.IsValid() ? G->Fade : 1)); })
		]
		+ SOverlay::Slot().HAlign(HAlign_Center).VAlign(VAlign_Center)
		[
			SNew(SVerticalBox)
			.Visibility_Lambda([G] { return G.IsValid() && (G->Stage == ELLStage::Menu || G->Stage == ELLStage::Card || G->Stage == ELLStage::End) ? EVisibility::HitTestInvisible : EVisibility::Collapsed; })
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center)
			[
				SNew(STextBlock).Font(Korean(34, true)).ColorAndOpacity(Amber)
				.Text_Lambda([G] { return FText::FromString(G.IsValid() ? G->CardTitle : FString()); })
			]
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center).Padding(0, 22)
			[
				SNew(STextBlock).Font(Korean(18)).ColorAndOpacity(Ink).Justification(ETextJustify::Center).WrapTextAt(900).LineHeightPercentage(1.35f)
				.Text_Lambda([G] { return FText::FromString(G.IsValid() ? G->CardText : FString()); })
			]
		]
		+ SOverlay::Slot().HAlign(HAlign_Center).VAlign(VAlign_Center)
		[
			SNew(SBox).WidthOverride(5).HeightOverride(5)
			.Visibility_Lambda([G] { return G.IsValid() && G->Fade < .1f ? EVisibility::HitTestInvisible : EVisibility::Collapsed; })
			[SNew(SImage).Image(White).ColorAndOpacity(FLinearColor(1, .9f, .7f, .45f))]
		]
		+ SOverlay::Slot().HAlign(HAlign_Center).VAlign(VAlign_Bottom).Padding(0, 0, 0, 64)
		[
			SNew(SVerticalBox)
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center).Padding(0, 0, 0, 10)[Panel(&ALLGameMode::Caption, 20, Ink, 940, ETextJustify::Center)]
			+ SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Center)[Panel(&ALLGameMode::Prompt, 15, Amber, 900, ETextJustify::Center)]
		]
		+ SOverlay::Slot().HAlign(HAlign_Right).VAlign(VAlign_Center).Padding(0, 0, 36, 60)[Panel(&ALLGameMode::Notebook, 16, Ink, 470, ETextJustify::Left)]
		+ SOverlay::Slot().HAlign(HAlign_Right).VAlign(VAlign_Center).Padding(0, 0, 36, 60)[Panel(&ALLGameMode::Choices, 16, Ink, 470, ETextJustify::Left)]
	];
}

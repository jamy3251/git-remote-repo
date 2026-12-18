#pragma once
#include "CoreMinimal.h"
#include "Widgets/SCompoundWidget.h"
class ALLGameMode;

class SLLHud : public SCompoundWidget
{
public:
	SLATE_BEGIN_ARGS(SLLHud) {}
		SLATE_ARGUMENT(TWeakObjectPtr<ALLGameMode>, Game)
	SLATE_END_ARGS()
	void Construct(const FArguments& A);
};

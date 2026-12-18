#pragma once
#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "LLBot.generated.h"

/** 검증용. 사람과 같은 함수(걷기, E, F, 숫자)만 써서 사흘을 끝까지 플레이한다. 순간이동하지 않는다. */
UCLASS()
class LASTLIGHT_API ALLBot : public AActor
{
	GENERATED_BODY()
public:
	ALLBot() { PrimaryActorTick.bCanEverTick = true; }
	virtual void Tick(float Dt) override;
	FString Policy = TEXT("careful");   // careful | gullible | cruel
protected:
	void Measure(int32 Key);
	virtual FString Prefix() const;
	bool Go(const FVector& P, const FVector& Look, float Reach);
	void Shot(const FString& Name);
	void Finish(bool bOk, const FString& Why);
	void Evening(float Dt);
	void Road(float Dt);
	float T = 0, Press = 0, Still = 0, EndFor = 0;
	int32 LastNight = 0, Verdict[2] = {0, 0}, Doubts = 0;
	FString Asked[2];
	bool bDecided = false, bDone = false;
	FVector Last = FVector::ZeroVector;
	TSet<FString> Shots;
	TMap<int32, TArray<float>> Frames;   // 단계별 실제 프레임 시간(ms)
	double Wall = 0;
};
